// 后台「房间 → 价格表」（店主 2026-12-16，docs/ROOM_PRICE_TABLE.md 第 3 节，JG1、JG2；5d-2）：
// 样子跟店里的 Excel 一样——一组一个房间类型、一行一个房型；房间名称、人数、房号、怎么收、起开、之后每小时、封顶 / 过夜、备注。
//   · 点一行改这一行（收费、更多设置）；「改」里能删这一行（先列出一起停用的房号再确认，店主 2026-12-18）；
//     房号格子点「改房号」先预览再确认；点房号打开单间设置（跟这一行不一样的带小点）；
//   · 勾几行「一起改」同一列；「改动记录」能改回去；「试算」照现在的价算、只算不记；
//   · 开单计时的房照这里收；技师服务的房、客房，门店打开「新房费计价」以后才按这里收。还没照这里收的房顶上列出来（RoomLegacyPrices）。
// 读 GET /api/admin/room-price-table；写的接口在 room-price-table.ts、room-price-rooms.ts，带看到的版本号。
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock3, FileUp, History, Layers, Plus, SlidersHorizontal } from 'lucide-react';
import { DEPARTMENT_NAMES, type RoomCenterRules } from '@shared/room-center-rules';
import { planCells } from '@shared/room-price-table';
import { ROOM_PRICE_MODE_LABELS } from '@shared/room-price-plan';
import { ROOM_PRICE_TABLE_FILE, type RoomGroupView, type RoomPriceRoomView, type RoomPriceRowView, type RoomPriceTableView } from '@shared/room-groups';
import { api } from '../../lib/api';
import { useCan } from '../../lib/session';
import { cn } from '../../lib/utils';
import { invalidateDomain } from '../../lib/queryDomains';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Badge, Button, Card, Notice, SectionTitle } from '../../components/ui';
import { RoomLegacyPricesNotice } from './RoomLegacyPrices';
import { RoomPriceImportDialog } from './RoomPriceImportDialog';
import { RoomAutoArrangeBatchDialog } from './RoomAutoArrangeBatchDialog';
import { BatchDialog, ChangesDialog, GroupDialog, RoomCellDialog, RoomSpaceDialog, RowDeleteDialog, RowDialog, TryDialog } from './RoomPriceDialogs';
import { flipped } from './listOps';
import { ExportLink } from './formParts';

export const ROOM_PRICE_TABLE_KEY = ['admin', 'room-price-table'] as const;

type Open =
  | { kind: 'group'; group: RoomGroupView | null }
  | { kind: 'row'; row: RoomPriceRowView | null; groupId: number | null }
  | { kind: 'delete'; row: RoomPriceRowView }
  | { kind: 'cell'; row: RoomPriceRowView }
  | { kind: 'space'; row: RoomPriceRowView; room: RoomPriceRoomView }
  | { kind: 'batch' }
  | { kind: 'changes'; row: RoomPriceRowView | null }
  | { kind: 'try' }
  | { kind: 'import' }
  | { kind: 'autoBatch'; groupId: number | null }
  | null;

/** 跟这一行不一样的单间（显示名、几人间、点单开关、不参加自动排房）：房号旁带小点 */
const differs = (row: RoomPriceRowView, room: RoomPriceRoomView) => !!room.displayName || room.orderOutlets !== null || room.autoExcluded || (row.capacity !== null && room.capacity !== row.capacity);

export function RoomPriceTableCard() {
  const can = useCan();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ROOM_PRICE_TABLE_KEY, queryFn: () => api.get<RoomPriceTableView>('/api/admin/room-price-table') });
  const rulesQ = useQuery({ queryKey: ['admin', 'room-center-rules'], queryFn: () => api.get<RoomCenterRules>('/api/admin/room-center-rules') });
  const newRoomFeeEnabled = Boolean(rulesQ.data?.newRoomFee?.enabled);
  const [open, setOpen] = useState<Open>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  /** 每一种保存（分组、改行、删行、改格、单间、批量、撤回、导入）都走这里：表用回包，房态、房型、台位、改动记录这些跟着刷新 */
  const saved = (t: RoomPriceTableView) => {
    qc.setQueryData(ROOM_PRICE_TABLE_KEY, t);
    void invalidateDomain(qc, 'rooms', { keep: ROOM_PRICE_TABLE_KEY });
  };
  /** 「改」框里点「删这一行」：关掉改的框，打开删的确认 */
  const editingRow = open?.kind === 'row' ? open.row : null;
  const allRows = useMemo(() => (q.data ? [...q.data.groups.flatMap((g) => g.rows), ...q.data.ungrouped] : []), [q.data]);
  const pickedRows = allRows.filter((r) => picked.has(r.categoryId));
  const toggle = (id: number) => setPicked((s) => flipped(s, id));

  const columns: DataColumn<RoomPriceRowView>[] = [
    {
      key: 'pick',
      header: <span className="sr-only">勾选</span>,
      cell: (r) => (
        <input
          type="checkbox"
          className="size-4 accent-[var(--color-pine)]"
          checked={picked.has(r.categoryId)}
          onChange={() => toggle(r.categoryId)}
          aria-label={`勾选「${r.name}」一起改`}
          data-testid={`rpt-pick-${r.name}`}
        />
      ),
    },
    { key: 'name', header: '房间名称', cell: (r) => r.name, cellClassName: 'font-semibold text-ink whitespace-normal min-w-[140px]' },
    { key: 'capacity', header: '人数', numeric: true, cell: (r) => (r.capacity === null ? '' : r.capacity) },
    {
      key: 'rooms',
      header: '房号',
      cell: (r) => (
        <div className="flex max-w-[260px] flex-wrap items-center gap-1">
          {r.rooms.length === 0 && <span className="text-clay">待补充</span>}
          {r.rooms.map((room) => (
            <button
              key={room.spaceId}
              type="button"
              onClick={() => setOpen({ kind: 'space', row: r, room })}
              className={cn(
                'relative rounded-md border px-1.5 py-0.5 text-[12.5px] tabular-nums hover:border-pine hover:bg-pine-tint',
                room.inUse ? 'border-pine/40 bg-pine-tint text-pine' : room.noHotelRoom ? 'border-dashed border-clay/50 bg-card text-clay' : 'border-line bg-card text-ink-2',
              )}
              title={`${room.displayName ? `${room.displayName} · ` : ''}${room.inUse ? '有人在用' : room.noHotelRoom ? '还没有客房房间，前台还不能入住（在下面「原来的配置」房型树里建）' : '空闲'}；点开单间设置`}
              data-testid={`rpt-room-${room.code}`}
            >
              {room.displayName ? `${room.displayName}（${room.code}）` : room.code}
              {room.noHotelRoom && <span className="sr-only">（还没有客房房间，前台还不能入住）</span>}
              {differs(r, room) && <span aria-label="跟这一行不一样" className="absolute -top-1 -right-1 size-2 rounded-full bg-yuzu" />}
            </button>
          ))}
          <Button size="sm" variant="ghost" onClick={() => setOpen({ kind: 'cell', row: r })} data-testid={`rpt-cell-${r.name}`}>
            改房号
          </Button>
        </div>
      ),
    },
    {
      key: 'mode',
      header: '怎么收',
      // 5e-1（待确认，默认做法 a）：没设收法的房型，「新房费计价」打开以后照原来的房费设置收；原来也没设的开不了计费
      cell: (r) =>
        r.plan ? (
          ROOM_PRICE_MODE_LABELS[r.plan.mode]
        ) : (
          <span className="text-clay" title={r.legacyText ? `还没设：新房费计价照原来的设置收（${r.legacyText}）` : '还没设：新房费计价开不了计费'}>
            {r.legacyText ? '还没设 · 照原来的收' : '还没设'}
          </span>
        ),
      cellTestId: (r) => `rpt-mode-${r.name}`,
    },
    { key: 'start', header: '起开', cell: (r) => (r.plan ? planCells(r.plan).start : ''), cellClassName: 'whitespace-normal max-w-[200px] text-ink-2' },
    { key: 'hour', header: '之后每小时', cell: (r) => (r.plan ? planCells(r.plan).hour : ''), cellClassName: 'tabular-nums text-ink-2' },
    { key: 'cap', header: '封顶 / 过夜', cell: (r) => (r.plan ? planCells(r.plan).cap : ''), cellClassName: 'tabular-nums text-ink-2' },
    { key: 'remark', header: '备注', cell: (r) => r.remark, cellClassName: 'whitespace-normal max-w-[200px] text-ink-3' },
    {
      key: 'edit',
      header: <span className="sr-only">改</span>,
      align: 'right',
      sticky: 'right',
      cell: (r) => (
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" icon={<History className="size-4" />} onClick={() => setOpen({ kind: 'changes', row: r })} data-testid={`rpt-history-${r.name}`}>
            <span className="sr-only">「{r.name}」的</span>记录
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setOpen({ kind: 'row', row: r, groupId: r.groupId })} data-testid={`rpt-edit-${r.name}`}>
            改
          </Button>
        </div>
      ),
    },
  ];

  const table = (rows: RoomPriceRowView[], label: string) => (
    <DataTable
      columns={columns}
      rows={rows}
      rowKey={(r) => r.categoryId}
      rowTestId={(r) => `rpt-row-${r.name}`}
      empty="这一组还没有房型：点「加一行」"
      caption={label}
      variant="plain"
      tableClassName="min-w-[1080px]"
    />
  );

  return (
    <Card className="space-y-4 p-5" data-testid="room-price-table-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTitle>价格表</SectionTitle>
        <div className="flex flex-wrap items-center gap-2">
          <ExportLink href="/api/admin/room-price-table/export" file={ROOM_PRICE_TABLE_FILE} testId="rpt-export">
            导出
          </ExportLink>
          <Button size="sm" variant="ghost" icon={<FileUp className="size-4" />} onClick={() => setOpen({ kind: 'import' })} data-testid="rpt-import">
            导入
          </Button>
          <Button size="sm" variant="ghost" icon={<Clock3 className="size-4" />} onClick={() => setOpen({ kind: 'try' })} disabled={!q.data} data-testid="rpt-try">
            试算
          </Button>
          <Button size="sm" variant="ghost" icon={<History className="size-4" />} onClick={() => setOpen({ kind: 'changes', row: null })} data-testid="rpt-changes">
            改动记录
          </Button>
          {can('settings.manage') && (
            <Button
              size="sm"
              variant="secondary"
              icon={<SlidersHorizontal className="size-4" />}
              onClick={() => setOpen({ kind: 'autoBatch', groupId: null })}
              disabled={!q.data}
              data-testid="rpt-auto-batch"
            >
              批量设自动排房
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            icon={<Layers className="size-4" />}
            onClick={() => setOpen({ kind: 'batch' })}
            disabled={pickedRows.length < 2}
            title={pickedRows.length < 2 ? '先勾两行以上' : undefined}
            data-testid="rpt-batch"
          >
            一起改{pickedRows.length ? `（${pickedRows.length} 行）` : ''}
          </Button>
          <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setOpen({ kind: 'group', group: null })} data-testid="rpt-group-new">
            新建房间类型
          </Button>
        </div>
      </div>
      <p className="text-[13px] text-ink-2">
        一组一个房间类型、一行一个房型，跟店里的价格表一样。改了马上生效，只管之后开始计费的房。
        {/* 店主 2026-12-20（JG59）：开单计时的房不看开关，一直照价格表收 */}
        {newRoomFeeEnabled
          ? '已开启「新房费计价」，当前价格表直接生效计费。'
          : '棋牌房、轰趴房、台位、电竞房、拼豆房这些开单计时的房已经照这里收；按摩房、足浴包房这些技师服务的房，还有客房，门店打开「新房费计价」以后才按这里收。'}
      </p>
      <RoomLegacyPricesNotice />
      {q.isError && <Notice tone="error">价格表没有取回来，请刷新重试。</Notice>}
      {!q.data && !q.isError && table([], '价格表')}
      {q.data?.groups.map((g) => (
        <section key={g.id} className="space-y-2 border-t border-line pt-4" aria-label={g.name} data-testid={`rpt-group-${g.name}`}>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[16px] font-bold text-ink">{g.name}</h3>
            {g.department && <Badge tone="neutral">{DEPARTMENT_NAMES[g.department]}</Badge>}
            {g.dispatchTechnician && <Badge tone="neutral">派技师</Badge>}
            {g.businessType && <Badge tone="neutral">业态 {g.businessType}</Badge>}
            <Badge tone="neutral">页签 {g.boardTab || g.name}</Badge>
            {(g.productCategoryCode || g.defaultProductCategoryCode) && <Badge tone="neutral">类目 {g.productCategoryCode || `${g.defaultProductCategoryCode}（默认）`}</Badge>}
            {(() => {
              const exN = g.rows.reduce((s, r) => s + r.rooms.filter((rm) => rm.autoExcluded).length, 0);
              return exN > 0 ? (
                can('settings.manage') ? (
                  <button
                    type="button"
                    onClick={() => setOpen({ kind: 'autoBatch', groupId: g.id })}
                    className="rounded-full border border-yuzu bg-yuzu-soft px-2 py-0.5 text-[12px] font-semibold text-yuzu-deep hover:border-pine"
                    title="点击批量调整这一组的自动排房设置"
                    data-testid={`rpt-group-excluded-${g.name}`}
                  >
                    不自动排 {exN} 间
                  </button>
                ) : (
                  <Badge tone="yuzu">不自动排 {exN} 间</Badge>
                )
              ) : null;
            })()}
            <div className="ml-auto flex gap-1">
              <Button size="sm" variant="ghost" onClick={() => setOpen({ kind: 'group', group: g })} data-testid={`rpt-group-edit-${g.name}`}>
                改组头
              </Button>
              <Button size="sm" variant="ghost" icon={<Plus className="size-4" />} onClick={() => setOpen({ kind: 'row', row: null, groupId: g.id })} data-testid={`rpt-row-new-${g.name}`}>
                加一行
              </Button>
            </div>
          </div>
          {/* 店主 2026-12-18（docs/CRM_ROOM_FLOW.md 第 69 节）：业态让这一组的房开不了房（导入时写成了房间类型名，如「足浴包房」），在这儿说怎么改 */}
          {g.businessTypeProblem && (
            <Notice tone="warning" data-testid={`rpt-group-biz-problem-${g.name}`}>
              {g.businessTypeProblem}（点「改组头」改；房间有人在用时等空了再改）
            </Notice>
          )}
          {table(g.rows, g.name)}
        </section>
      ))}
      {q.data && q.data.ungrouped.length > 0 && (
        <section className="space-y-2 border-t border-line pt-4" aria-label="还没归组" data-testid="rpt-ungrouped">
          <h3 className="text-[16px] font-bold text-ink">还没归组的房型</h3>
          <p className="text-[12.5px] text-ink-3">以前建的房型。点「改」选它归哪个房间类型；导入店里的价格表时也会按表归好。</p>
          {table(q.data.ungrouped, '还没归组的房型')}
        </section>
      )}
      {q.data && q.data.groups.length === 0 && <Notice tone="info">还没有房间类型：点「新建房间类型」，或导入店里的价格表。</Notice>}

      {open?.kind === 'group' && <GroupDialog group={open.group} onClose={() => setOpen(null)} onSaved={saved} />}
      {open?.kind === 'row' && q.data && (
        <RowDialog
          row={open.row}
          groupId={open.groupId}
          groups={q.data.groups}
          onClose={() => setOpen(null)}
          onSaved={saved}
          onDelete={editingRow ? () => setOpen({ kind: 'delete', row: editingRow }) : undefined}
        />
      )}
      {open?.kind === 'delete' && <RowDeleteDialog row={open.row} onClose={() => setOpen(null)} onSaved={saved} />}
      {open?.kind === 'cell' && <RoomCellDialog row={open.row} onClose={() => setOpen(null)} onSaved={saved} />}
      {open?.kind === 'space' && <RoomSpaceDialog row={open.row} room={open.room} onClose={() => setOpen(null)} onSaved={saved} />}
      {open?.kind === 'batch' && (
        <BatchDialog
          rows={pickedRows}
          onClose={() => setOpen(null)}
          onSaved={(t) => {
            saved(t);
            setPicked(new Set());
          }}
        />
      )}
      {open?.kind === 'changes' && <ChangesDialog row={open.row} onClose={() => setOpen(null)} onSaved={saved} />}
      {open?.kind === 'import' && <RoomPriceImportDialog onClose={() => setOpen(null)} onSaved={saved} />}
      {open?.kind === 'try' && <TryDialog rows={allRows.filter((r) => r.plan)} newRoomFeeEnabled={newRoomFeeEnabled} onClose={() => setOpen(null)} />}
      {open?.kind === 'autoBatch' && <RoomAutoArrangeBatchDialog initialGroupId={open.groupId} onClose={() => setOpen(null)} />}
    </Card>
  );
}

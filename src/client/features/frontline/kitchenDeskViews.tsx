// 后厨出品新版（KitchenDeskPage）左边那一块的几种样子：档口屏（一个档口排着的菜）、厨师长总控（各档口汇总）、
// 设置（菜去哪个档口）、传菜口（一桌、一张手牌、一个房间一格）。只画，不发请求；选中、动作都由页面给。
import type { ReactNode } from 'react';
import { BellRing, Zap } from 'lucide-react';
import { kitchenElapsed, type KitchenItem, type MenuDish } from '@shared/dining';
import { partsText } from '@shared/dishes';
import { agingOf, allDayOf } from '@shared/kitchen-overview';
import { cn } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Badge } from '../../components/ui';
import {
  CELL_GROUP_LABEL,
  cellState,
  rowClock,
  rowClosed,
  rowCreated,
  rowFresh,
  rowHold,
  rowKey,
  rowName,
  rowNote,
  rowQty,
  rowRush,
  rowStation,
  rowStatus,
  rowUrgent,
  rowWhere,
  statusText,
  type CellGroup,
  type DeskRow,
  type PassCell,
  type StationSummary,
} from './kitchenDeskModel';

const AGE_TONE = { fresh: 'bg-pine', aging: 'bg-yuzu', late: 'bg-clay' } as const;

/**
 * 等了多久的细条（店主 2026-12-05 后厨完善，docs/KITCHEN_OVERVIEW.md）：长度 = 下单到现在占「多少分钟标红」的几成，满了就是超时；
 * 颜色同后厨总览的三档（还早 / 快到了 / 超时）。字在上面照旧写，条只是一眼看出快不快
 */
function AgeBar({ createdAt, now, warnMinutes }: { createdAt: string; now: number; warnMinutes: number }) {
  const share = Math.min(1, Math.max(0, (now - new Date(createdAt).getTime()) / 60_000 / warnMinutes));
  return (
    <span className="block h-1 w-20 overflow-x-clip rounded-full bg-paper-3/70" aria-hidden>
      <span className={cn('block h-full origin-left rounded-full', AGE_TONE[agingOf(createdAt, now, warnMinutes)])} style={{ transform: `scaleX(${share})` }} />
    </span>
  );
}

/** 同一道菜合起来几份（all-day count，同后厨总览）：只算待做、在做的（等叫、做好的不算），一锅能一起做的一眼看出来 */
export function AllDayStrip({ rows }: { rows: readonly DeskRow[] }) {
  const list = allDayOf(
    rows.filter((r) => !rowHold(r) && (rowStatus(r) === 'queued' || rowStatus(r) === 'cooking')).map((r) => ({ name: rowName(r), quantity: rowQty(r) })),
    50,
  )
    .filter((d) => d.quantity > 1)
    .slice(0, 8);
  if (!list.length) return null;
  return (
    <ul className="flex flex-wrap gap-2 px-4 py-2.5" aria-label="同一道菜合起来" data-testid="kitchen-allday">
      {list.map((d) => (
        <li key={d.name} className="flex items-center gap-2 rounded-full bg-paper-3/70 py-0.5 pr-3 pl-0.5">
          <span className="num grid h-7 min-w-7 place-items-center rounded-full bg-ink px-1.5 text-[14px] font-bold text-paper">{d.quantity}</span>
          <span className="max-w-[10rem] truncate text-[13px]">{d.name}</span>
        </li>
      ))}
    </ul>
  );
}

/** 状态的小牌子：待做、在做、等叫（灰）、做好了 */
export function StatusBadge({ r }: { r: DeskRow }) {
  const s = statusText(r);
  return <Badge tone={s === '在做' ? 'lake' : s === '等叫' ? 'neutral' : s === '做好了' ? 'pine' : 'yuzu'}>{s}</Badge>;
}

/** 加急、被催、已结账、打包、备注这几样小标记 */
export function RowFlags({ r }: { r: DeskRow }) {
  return (
    <>
      {rowUrgent(r) && (
        <Badge tone="clay" icon={<Zap className="size-3" />}>
          加急
        </Badge>
      )}
      {rowRush(r) > 0 && (
        <Badge tone="ember" icon={<BellRing className="size-3" />}>
          被催{rowRush(r) > 1 ? ` ${rowRush(r)} 次` : ''}
        </Badge>
      )}
      {r.kind === 'item' && r.k.takeaway && <Badge tone="lake">打包</Badge>}
      {rowClosed(r) && <Badge tone="ember">{(r.kind === 'item' ? r.k.tableName : r.p.tableName) !== null ? '这桌已结账' : '客人已结账'}</Badge>}
    </>
  );
}

export function StationTable({
  rows,
  selKey,
  now,
  warnMinutes,
  loading,
  empty,
  onPick,
  rowActs,
  every = false,
}: {
  rows: DeskRow[];
  selKey: string | null;
  now: number;
  warnMinutes: number;
  loading: boolean;
  empty: string;
  onPick: (r: DeskRow) => void;
  /** 窄屏选中那一行下面的触屏按钮 */
  rowActs: (r: DeskRow) => ReactNode;
  /** 「全部档口」：多一列在哪个档口（窄屏写在菜名下面） */
  every?: boolean;
}) {
  const columns: DataColumn<DeskRow>[] = [
    {
      key: 'name',
      header: '菜',
      className: 'pl-4',
      cell: (r) => {
        const clock = rowClock(r, now, warnMinutes);
        return (
          <>
            {/* 新单（照旧版：下单 60 秒内）：写「新单」两个字，整行也浅浅地亮一下 */}
            {rowFresh(r, now) && (
              <span className="mr-1.5 inline-block align-middle" data-testid="kitchen-fresh">
                <Badge tone="yuzu">新单</Badge>
              </span>
            )}
            <span className={cn('text-[16px] font-bold', rowHold(r) && 'text-ink-3')}>{rowName(r)}</span>
            {rowNote(r) && <span className="ml-2 rounded-md bg-yuzu-tint px-1.5 py-0.5 text-[12.5px] font-bold text-yuzu-deep">{rowNote(r)}</span>}
            <span className="ml-1.5 inline-flex flex-wrap gap-1 align-middle">
              <RowFlags r={r} />
            </span>
            {r.kind === 'item' && r.k.parts.length > 0 && <span className="block text-[12.5px] font-semibold text-lake">含 {partsText(r.k.parts)}</span>}
            {r.kind === 'part' && <span className="block text-[12.5px] text-ink-3">套餐「{r.p.comboName}」在这个档口出的一样</span>}
            {rowHold(r) && <span className="block text-[12.5px] text-ink-3">等叫：服务员起菜以后才能做</span>}
            {/* 窄屏：给谁、等了多久挪到菜名下面 */}
            <span className="block text-[12.5px] text-ink-2 md:hidden">
              {every && `${rowStation(r)} · `}
              {rowWhere(r)} · <span className={clock.late ? 'font-bold text-clay' : ''}>{clock.text}</span>
            </span>
            {selKey === rowKey(r) && <div className="mt-2 md:hidden">{rowActs(r)}</div>}
          </>
        );
      },
    },
    { key: 'qty', header: '份数', align: 'right', cell: (r) => <span className={cn('num text-[18px] font-bold', rowHold(r) && 'text-ink-3')}>×{rowQty(r)}</span> },
    ...(every ? [{ key: 'station', header: '档口', className: 'hidden md:table-cell', cellClassName: 'text-[13.5px] text-ink-2', cell: rowStation }] : []),
    { key: 'where', header: '给谁', className: 'hidden md:table-cell', cellClassName: 'text-[13.5px] font-semibold', cell: (r) => rowWhere(r) },
    { key: 'status', header: '状态', cell: (r) => <StatusBadge r={r} /> },
    {
      key: 'clock',
      header: '等了',
      className: 'hidden pr-4 md:table-cell',
      cell: (r) => {
        const clock = rowClock(r, now, warnMinutes);
        return (
          <span className="inline-flex flex-col gap-1">
            <span className={cn('num text-[13px]', clock.late ? 'font-bold text-clay' : rowHold(r) ? 'text-ink-3' : 'text-ink-2')}>{clock.text}</span>
            {!rowHold(r) && <AgeBar createdAt={rowCreated(r)} now={now} warnMinutes={warnMinutes} />}
          </span>
        );
      },
    },
  ];
  return (
    <DataTable
      columns={columns}
      rows={loading ? undefined : rows}
      rowKey={rowKey}
      variant="plain"
      stickyHeader
      onRowClick={onPick}
      rowLabel={(r) => `${rowName(r)} ×${rowQty(r)}，${rowWhere(r)}，${statusText(r)}`}
      rowClassName={(r) =>
        cn(
          rowKey(r) === selKey ? 'bg-yuzu-soft/40 outline outline-1 -outline-offset-1 outline-yuzu' : rowHold(r) ? 'bg-paper-2/70' : rowFresh(r, now) && 'bg-yuzu-tint/50',
          rowClock(r, now, warnMinutes).late && 'shadow-[inset_4px_0_0_var(--color-clay)]',
          !rowClock(r, now, warnMinutes).late && rowStatus(r) === 'cooking' && 'shadow-[inset_4px_0_0_var(--color-lake)]',
        )
      }
      rowTestId={(r) => `kitchen-row-${rowKey(r)}`}
      empty={empty}
      caption="这个档口排着的菜"
      tableClassName="w-full"
    />
  );
}

export function SummaryTable({ list, selId, onPick, empty }: { list: StationSummary[]; selId: number | null; onPick: (s: StationSummary) => void; empty: string }) {
  const columns: DataColumn<StationSummary>[] = [
    { key: 'name', header: '档口', className: 'pl-4', cell: (s) => <span className="text-[15px] font-bold">{s.station.name}</span> },
    { key: 'queued', header: '待做', numeric: true, cell: (s) => `${s.queued} 道${s.held ? ` · 等叫 ${s.held}` : ''}` },
    { key: 'cooking', header: '在做', numeric: true, cell: (s) => `${s.cooking} 道` },
    { key: 'late', header: '超时', numeric: true, cell: (s) => (s.late ? <b className="text-clay">{s.late} 道超时</b> : <span className="text-ink-4">—</span>) },
    {
      key: 'pressed',
      header: '压在传菜口',
      numeric: true,
      className: 'hidden sm:table-cell',
      cell: (s) => (s.pressed ? <b className="text-clay">{s.pressed} 道</b> : <span className="text-ink-4">—</span>),
    },
    { key: 'std', header: '标准出品', className: 'hidden lg:table-cell', cellClassName: 'text-ink-4', cell: () => '暂未开放' },
    { key: 'pass', header: '出到', className: 'hidden pr-4 lg:table-cell', cellClassName: 'text-ink-4', cell: () => '暂未开放' },
  ];
  return (
    <DataTable
      columns={columns}
      rows={list}
      rowKey={(s) => s.station.id}
      variant="plain"
      stickyHeader
      onRowClick={onPick}
      rowLabel={(s) => `${s.station.name}，待做 ${s.queued}，在做 ${s.cooking}`}
      rowClassName={(s) => cn(s.station.id === selId && 'bg-yuzu-soft/40 outline outline-1 -outline-offset-1 outline-yuzu', s.late > 0 && 'shadow-[inset_4px_0_0_var(--color-clay)]')}
      rowTestId={(s) => `kitchen-sum-${s.station.id}`}
      empty={empty}
      caption="各档口汇总"
      tableClassName="w-full"
    />
  );
}

export function CfgTable({ dishes, selId, onPick, empty }: { dishes: MenuDish[]; selId: number | null; onPick: (d: MenuDish) => void; empty: string }) {
  const columns: DataColumn<MenuDish>[] = [
    { key: 'name', header: '菜', className: 'pl-4', cell: (d) => <span className="font-bold">{d.name}</span> },
    { key: 'station', header: '出品档口', cell: (d) => d.stationName },
    { key: 'pot', header: '一锅最多', className: 'hidden sm:table-cell', cellClassName: 'text-ink-4', cell: () => '暂未开放' },
    { key: 'split', header: '在哪分', className: 'hidden pr-4 sm:table-cell', cellClassName: 'text-ink-4', cell: () => '暂未开放' },
  ];
  return (
    <DataTable
      columns={columns}
      rows={dishes}
      rowKey={(d) => d.id}
      variant="plain"
      stickyHeader
      onRowClick={onPick}
      rowLabel={(d) => `${d.name}，${d.stationName}`}
      rowClassName={(d) => (d.id === selId ? 'bg-yuzu-soft/40 outline outline-1 -outline-offset-1 outline-yuzu' : undefined)}
      rowTestId={(d) => `kitchen-dish-${d.id}`}
      empty={empty}
      caption="后厨的菜去哪个档口"
      tableClassName="w-full"
    />
  );
}

export const itemLine = (k: KitchenItem, now: number) =>
  k.status === 'done' ? `做好 ${k.doneAt ? kitchenElapsed(k.doneAt, now) : 0} 分钟` : k.hold ? '等叫' : k.status === 'cooking' ? `在做 · ${k.stationName}` : `待做 · ${k.stationName}`;

export function PassGrid({
  cells,
  selKey,
  now,
  onPick,
  empty,
  cellActs,
}: {
  cells: PassCell[];
  selKey: string | null;
  now: number;
  onPick: (c: PassCell) => void;
  empty: string;
  /** 窄屏（商米 V3 360×800）选中那一格下面的触屏按钮（F6 上菜在这里点）；宽屏在右边「选中这一格」里 */
  cellActs: (c: PassCell) => ReactNode;
}) {
  if (!cells.length) return <p className="px-4 py-10 text-center text-[13px] text-ink-3">{empty}</p>;
  const groups = [...new Set(cells.map((c) => c.group))] as CellGroup[];
  return (
    <div className="space-y-3 p-3" data-testid="kitchen-pass-grid">
      {groups.map((g) => {
        const list = cells.filter((c) => c.group === g);
        return (
          <section key={g}>
            <h3 className="mb-1.5 text-[12.5px] font-semibold text-ink-3">
              {CELL_GROUP_LABEL[g]} <span className="num">{list.filter((c) => c.allReady).length}</span> 格可以走 · 共 <span className="num">{list.length}</span> 格
            </h3>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-2">
              {list.map((c) => (
                <div key={c.key} className="min-w-0">
                  <button
                    type="button"
                    onClick={() => onPick(c)}
                    className={cn(
                      'w-full min-w-0 rounded-[12px] border bg-card px-3 py-2 text-left',
                      c.pressed ? 'border-clay bg-clay-soft/40' : c.allReady ? 'border-pine bg-pine-tint' : 'border-line',
                      c.key === selKey && 'outline outline-2 outline-offset-1 outline-yuzu',
                    )}
                    data-testid={`kitchen-cell-${c.label}`}
                    data-state={cellState(c)}
                    aria-pressed={c.key === selKey}
                  >
                    <span className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-[16px] font-bold">{c.label}</span>
                      <span className="num shrink-0 text-[12px] text-ink-3" data-testid="kitchen-ready-count">
                        齐了 {c.ready.length} / {c.items.length}
                      </span>
                      <Badge tone={c.allReady ? 'pine' : c.ready.length ? 'yuzu' : 'neutral'}>{c.pressed ? '压单' : cellState(c)}</Badge>
                    </span>
                    {c.closed && (
                      <span className="mt-1 inline-block">
                        <Badge tone="ember">{c.group === 'table' ? '这桌已结账' : '客人已结账'}</Badge>
                      </span>
                    )}
                    <ul className="mt-1 grid gap-0.5 text-[12.5px]">
                      {c.items.slice(0, 5).map((k) => (
                        <li key={k.id} className="flex gap-2">
                          <span className={cn('min-w-0 flex-1 truncate', k.status === 'done' ? 'font-bold text-ink' : 'text-ink-2')}>
                            {k.name} ×{k.quantity}
                          </span>
                          <span className={cn('num shrink-0', k.status === 'done' ? 'text-pine' : 'text-ink-3')}>{itemLine(k, now).split(' · ')[0]}</span>
                        </li>
                      ))}
                      {c.items.length > 5 && <li className="text-ink-3">还有 {c.items.length - 5} 道</li>}
                    </ul>
                    {c.orderNote && <span className="mt-1 block truncate text-[12.5px] font-semibold text-yuzu-deep">整单：{c.orderNote}</span>}
                  </button>
                  {c.key === selKey && <div className="mt-1.5 md:hidden">{cellActs(c)}</div>}
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

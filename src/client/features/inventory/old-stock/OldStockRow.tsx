// 旧货入库的一行：上面是几格要填的，下面一条写着对上了哪一样、是不是新物品、还差什么。
import { memo } from 'react';
import { Trash2, X } from 'lucide-react';
import type { MaterialCategory } from '@shared/material-categories';
import { formatQty } from '@shared/quantity';
import { cn } from '../../../lib/utils';
import { Badge, Button, IconButton, Input } from '../../../components/ui';
import { CategoryPicker } from '../categories/CategoryPicker';
import type { Judged, OldRow } from './rows';

export const ROW_GRID = 'md:grid-cols-[minmax(0,1.5fr)_minmax(0,1.1fr)_92px_116px_110px_36px]';
/** 整件的单位：入库以后单位不能改，提醒一句 */
const PACKS = ['箱', '件', '打', '捆'];

export interface RowActions {
  patch: (key: number, p: Partial<OldRow>) => void;
  remove: (key: number) => void;
  /** 数量加到上面那一行，这一行去掉 */
  mergeUp: (key: number, into: number) => void;
}

export const OldStockRow = memo(function OldStockRow({
  row,
  judged: j,
  dup,
  show,
  categories,
  actions,
}: {
  row: OldRow;
  judged: Judged | null;
  /** 和上面哪一行是同一样；canAdd = 数量能直接加上去 */
  dup: { key: number; no: number; canAdd: boolean } | null;
  /** 填了一半的先不报错 */
  show: boolean;
  categories: readonly MaterialCategory[];
  actions: RowActions;
}) {
  const set = (p: Partial<OldRow>) => actions.patch(row.key, p);
  const kind = show ? j?.issue?.kind : undefined;
  const near = show && kind === 'near' ? j!.near : [];
  const bad = show && !!j && (!!j.issue || !!dup) && !near.length;
  return (
    <li
      className={cn('scroll-mt-4 border-b border-line/70 px-5 py-3 last:border-0', bad && 'bg-clay-soft/40', near.length > 0 && 'bg-yuzu-soft/50')}
      data-testid="old-row"
      data-stuck={bad || near.length > 0 ? '' : undefined}
    >
      <div className={cn('grid grid-cols-2 gap-x-3 gap-y-2 md:items-center', ROW_GRID)}>
        <Input
          value={row.name}
          maxLength={80}
          onChange={(e) => set({ name: e.target.value })}
          aria-label={`第 ${row.no} 行名称`}
          placeholder="名称"
          invalid={kind === 'name'}
          className="col-span-2 h-10 px-3 text-[14px] font-semibold md:col-span-1"
        />
        <Input
          value={row.spec}
          maxLength={120}
          onChange={(e) => set({ spec: e.target.value })}
          aria-label="规格"
          placeholder="规格"
          invalid={kind === 'spec'}
          className="col-span-2 h-10 px-3 text-[13px] md:col-span-1"
        />
        <Input
          value={row.unit}
          maxLength={12}
          onChange={(e) => set({ unit: e.target.value })}
          aria-label="单位"
          placeholder="单位"
          list="old-units"
          invalid={kind === 'unit'}
          className="h-10 px-3 text-[13px]"
        />
        <Input
          value={row.qty}
          maxLength={16}
          onChange={(e) => set({ qty: e.target.value })}
          aria-label="现有数量"
          placeholder="数量"
          inputMode="decimal"
          invalid={kind === 'qty'}
          className="num h-10 px-3 text-right text-[15px] font-bold"
        />
        <Input
          value={row.location}
          maxLength={40}
          onChange={(e) => set({ location: e.target.value })}
          aria-label="存放位置"
          placeholder="存放位置"
          invalid={kind === 'location'}
          className="h-10 px-3 text-[13px]"
        />
        <IconButton label={`删掉第 ${row.no} 行`} className="justify-self-end" onClick={() => actions.remove(row.key)}>
          <Trash2 className="size-4" />
        </IconButton>
      </div>
      {show && j && (
        <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-2 text-[12.5px]">
          <span className="num text-[12px] whitespace-nowrap text-ink-3">第 {row.no} 行</span>
          {near.length > 0 ? (
            <>
              <Badge tone="yuzu">名称相近</Badge>
              <span className="min-w-0 font-semibold text-ink-2">系统里已经有相近的，点一下是哪一样</span>
              {near.map((m) => (
                <Button key={m.id} size="sm" className="h-auto min-h-9 max-w-full py-1.5 text-left whitespace-normal" onClick={() => set({ pick: m.id })} data-testid="old-near">
                  <span className="min-w-0">
                    {m.name}
                    {m.specification && <span className="ml-1.5 font-normal text-ink-3">{m.specification}</span>}
                    <span className="num ml-1.5 font-normal text-ink-3">{m.code}</span>
                  </span>
                </Button>
              ))}
              <Button size="sm" onClick={() => set({ pick: 'new' })} data-testid="old-near-new">
                都不是，新建
              </Button>
            </>
          ) : (
            <Line row={row} j={j} dup={dup} categories={categories} set={set} actions={actions} />
          )}
        </div>
      )}
    </li>
  );
});

function Line({
  row,
  j,
  dup,
  categories,
  set,
  actions,
}: {
  row: OldRow;
  j: Judged;
  dup: { key: number; no: number; canAdd: boolean } | null;
  categories: readonly MaterialCategory[];
  set: (p: Partial<OldRow>) => void;
  actions: RowActions;
}) {
  const { material: m, issue } = j;
  const picked = typeof row.pick === 'number';
  const total = m && j.qtyMilli !== null ? m.stockMilli + j.qtyMilli : null;
  return (
    <>
      {m ? (
        <Badge tone="pine" className="max-w-full min-w-0">
          <span className="min-w-0 truncate" title={m.name}>
            已有 <span className="num">{m.code}</span> {m.name}
          </span>
        </Badge>
      ) : (
        issue?.kind !== 'name' && issue?.kind !== 'stopped' && <Badge tone="lake">新物品，自动建</Badge>
      )}
      {row.pick !== null && (
        <button type="button" className="tap relative font-semibold text-pine hover:underline" onClick={() => set({ pick: null })}>
          {picked ? '不是这一样' : '重新选'}
        </button>
      )}
      {issue || dup ? (
        <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-2 font-semibold text-clay">
          <span className="flex min-w-0 items-start gap-1.5">
            <X className="mt-0.5 size-4 shrink-0" />
            {issue && (issue.kind !== 'again' || !dup) ? issue.text : `和第 ${dup!.no} 行是同一样，请合成一行`}
          </span>
          {j.convert && (
            <Button size="sm" onClick={() => set({ unit: j.convert!.unit, qty: j.convert!.qty, autoUnit: false })} data-testid="old-convert">
              换成 {j.convert.qty} {j.convert.unit}
            </Button>
          )}
          {issue?.kind === 'unit' && !row.unit.trim() && m && (
            <Button size="sm" onClick={() => set({ unit: m.inventoryUnit })}>
              就按{m.inventoryUnit}
            </Button>
          )}
          {issue?.kind === 'server' && (
            <Button size="sm" onClick={() => set({})} data-testid="old-recheck">
              看过了，重新核对
            </Button>
          )}
          {issue?.kind === 'again' && !dup && (
            <Button size="sm" onClick={() => set({ again: true })} data-testid="old-again">
              是另一批，加上去
            </Button>
          )}
          {dup?.canAdd && (
            <Button size="sm" onClick={() => actions.mergeUp(row.key, dup.key)} data-testid="old-merge-up">
              数量加到第 {dup.no} 行
            </Button>
          )}
        </span>
      ) : m ? (
        m.stockMilli > 0 && (
          <span className="min-w-0 text-ink-3">
            系统里已有 {formatQty(m.stockMilli)} {m.inventoryUnit}，入库后变成 {formatQty(total!)} {m.inventoryUnit}；这批要是已经算在里面，就删掉这一行
          </span>
        )
      ) : (
        PACKS.includes(row.unit.trim()) && <span className="min-w-0 font-semibold text-yuzu-deep">入库以后单位不能改：拆开来领的，改成最小的单位再填数量</span>
      )}
      {!m && !dup && issue?.kind !== 'name' && issue?.kind !== 'stopped' && (
        <span className="flex w-full min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5">
          <span className="w-full sm:w-72">
            <CategoryPicker categories={categories} value={j.category?.id ?? null} onChange={(c) => set({ categoryId: c.id })} placeholder="选小类（分不清先空着）" testId={`old-category-${row.no}`} />
          </span>
          {j.category ? (
            <>
              {j.guessed && <span className="text-ink-3">按名称猜的，不对就改</span>}
              <button type="button" className="tap relative font-semibold text-pine hover:underline" onClick={() => set({ categoryId: null })}>
                分不清
              </button>
            </>
          ) : (
            <span className="text-ink-3">先给临时编号，采购选好小类再换</span>
          )}
        </span>
      )}
    </>
  );
}

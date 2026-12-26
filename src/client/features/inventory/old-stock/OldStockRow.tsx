// 旧货入库、旧货出库的一行：上面是几格要填的，下面一条写着对上了哪一样、是不是新物品、出到哪里、还差什么。
import { memo, useState } from 'react';
import { Trash2, X } from 'lucide-react';
import type { Department, Material } from '@shared/inventory';
import type { MaterialCategory } from '@shared/material-categories';
import type { OldStockCol, OldStockWay } from '@shared/old-stock';
import { formatQty } from '@shared/quantity';
import { cn } from '../../../lib/utils';
import { Badge, Button, IconButton, Input, Select } from '../../../components/ui';
import { CategoryPicker } from '../categories/CategoryPicker';
import { MaterialPicker } from '../inputs';
import { sayBroken } from './formulas';
import type { Judged, OldRow } from './rows';

export const ROW_GRID: Record<OldStockWay, string> = {
  in: 'md:grid-cols-[minmax(0,1.5fr)_minmax(0,1.1fr)_84px_104px_92px_104px_36px]',
  out: 'md:grid-cols-[minmax(0,1.5fr)_minmax(0,1.1fr)_84px_104px_168px_36px]',
};
/** 整件的单位：入库以后单位不能改，提醒一句 */
const PACKS = ['箱', '件', '打', '捆'];
const LINK = 'tap relative font-semibold text-pine hover:underline';

export interface RowActions {
  /** 选了哪一样、小类、部门、算不算用掉：表里写法一样的行一起改 */
  patch: (key: number, p: Partial<OldRow>) => void;
  remove: (key: number) => void;
}
/** 整页共用的：几百行传同一份 */
export interface RowShared {
  way: OldStockWay;
  today: string;
  materials: Material[];
  categories: readonly MaterialCategory[];
  departments: readonly Department[];
  actions: RowActions;
}
interface RowProps {
  row: OldRow;
  judged: Judged | null;
  /** 和上面第几行是同一样；0 = 不是 */
  sameNo: number;
  /** 填了一半的先不报错 */
  show: boolean;
  shared: RowShared;
}

export const OldStockRow = memo(function OldStockRow({ row, judged: j, sameNo, show, shared }: RowProps) {
  const { way, actions, departments } = shared;
  const set = (p: Partial<OldRow>) => actions.patch(row.key, p);
  const kind = show ? j?.issue?.kind : undefined;
  const near = show && kind === 'near' ? j!.near : [];
  const bad = show && !!j?.issue && !near.length;
  const broken = (col: OldStockCol) => show && !!j?.broken.some((c) => c.blocks && c.col === col);
  return (
    <li
      className={cn('scroll-mt-4 border-b border-line/70 px-5 py-3 last:border-0', bad && 'bg-clay-soft/40', near.length > 0 && 'bg-yuzu-soft/50')}
      data-testid="old-row"
      data-stuck={bad || near.length > 0 ? '' : undefined}
    >
      <div className={cn('grid grid-cols-2 gap-x-3 gap-y-2 md:items-center', ROW_GRID[way])}>
        <Input
          value={row.name}
          maxLength={80}
          onChange={(e) => set({ name: e.target.value })}
          aria-label={`第 ${row.no} 行名称`}
          placeholder="名称"
          invalid={kind === 'name' || broken('name')}
          className="col-span-2 h-10 px-3 text-[14px] font-semibold md:col-span-1"
        />
        <Input
          value={row.spec}
          maxLength={120}
          onChange={(e) => set({ spec: e.target.value })}
          aria-label="规格"
          placeholder="规格"
          invalid={kind === 'spec' || broken('spec')}
          className="col-span-2 h-10 px-3 text-[13px] md:col-span-1"
        />
        <Input
          value={row.unit}
          maxLength={12}
          onChange={(e) => set({ unit: e.target.value })}
          aria-label="单位"
          placeholder="单位"
          list="old-units"
          invalid={kind === 'unit' || broken('unit')}
          className="h-10 px-3 text-[13px]"
        />
        <Input
          value={row.qty}
          maxLength={16}
          onChange={(e) => set({ qty: e.target.value })}
          aria-label={way === 'in' ? '入库数量' : '实发数量'}
          placeholder="数量"
          inputMode="decimal"
          invalid={kind === 'qty' || kind === 'short' || broken('qty')}
          className="num h-10 px-3 text-right text-[15px] font-bold"
        />
        {way === 'in' ? (
          <>
            <Input
              value={row.price}
              maxLength={16}
              onChange={(e) => set({ price: e.target.value })}
              aria-label="单价"
              placeholder="单价"
              inputMode="decimal"
              className="num h-10 px-3 text-right text-[13px]"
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
          </>
        ) : (
          <Select
            value={j?.dept?.id ?? row.dept ?? ''}
            onChange={(e) => set({ dept: e.target.value === '' ? null : Number(e.target.value) })}
            aria-label="领用部门"
            aria-invalid={kind === 'dept' || broken('dept')}
            className="text-[13px]"
          >
            <option value="">选部门</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </Select>
        )}
        <IconButton label={`删掉第 ${row.no} 行`} className="justify-self-end max-md:col-start-2" onClick={() => actions.remove(row.key)}>
          <Trash2 className="size-4" />
        </IconButton>
      </div>
      {show && j && (
        <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-2 text-[12.5px]">
          <span className="num text-[12px] whitespace-nowrap text-ink-3">第 {row.no} 行</span>
          {near.length > 0 ? <Near near={near} way={way} set={set} /> : <Line row={row} j={j} sameNo={sameNo} set={set} shared={shared} />}
        </div>
      )}
    </li>
  );
});

function Near({ near, way, set }: { near: Material[]; way: OldStockWay; set: (p: Partial<OldRow>) => void }) {
  return (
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
        {way === 'in' ? '都不是，新建' : '都不是，自己找'}
      </Button>
    </>
  );
}

/** 从系统里找是哪一样。点了才打开：几百行都带着几千种物料的下拉，页面会卡 */
function FindMaterial({ label, materials, onPick }: { label: string; materials: Material[]; onPick: (id: number) => void }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <Button size="sm" onClick={() => setOpen(true)} data-testid="old-find">
        {label}
      </Button>
    );
  }
  return (
    <span className="flex w-full min-w-0 items-center gap-2" data-testid="old-finding">
      <MaterialPicker materials={materials} onPick={(m) => onPick(m.id)} className="min-w-0 flex-1 sm:max-w-96" />
      <Button size="sm" onClick={() => setOpen(false)}>
        收起
      </Button>
    </span>
  );
}

interface LineProps {
  row: OldRow;
  j: Judged;
  sameNo: number;
  set: (p: Partial<OldRow>) => void;
  shared: RowShared;
}
function Line({ row, j, sameNo, set, shared }: LineProps) {
  const { way, categories, materials } = shared;
  const { material: m, issue } = j;
  const broken = (...cols: OldStockCol[]) => j.broken.some((c) => cols.includes(c.col));
  const named = issue?.kind !== 'name' && issue?.kind !== 'stopped' && !broken('name', 'spec');
  const dropped = j.broken.filter((c) => !c.blocks);
  const isNew = way === 'in' && !m && named;
  return (
    <>
      {m && (
        <Badge tone="pine" className="max-w-full min-w-0">
          <span className="min-w-0 truncate" title={m.name}>
            已有 <span className="num">{m.code}</span> {m.name}
          </span>
        </Badge>
      )}
      {isNew && <Badge tone="lake">新物品，自动建</Badge>}
      {row.pick !== null && (
        <button type="button" className={LINK} onClick={() => set({ pick: null })}>
          {typeof row.pick === 'number' ? '不是这一样' : '重新选'}
        </button>
      )}
      {row.date && issue?.kind !== 'date' && !broken('date') && <span className="num whitespace-nowrap text-ink-3">{row.date}</span>}
      {sameNo > 0 && named && <span className="text-ink-3">和第 {sameNo} 行是同一样，数量会加在一起</span>}
      {issue && <Problem row={row} j={j} set={set} shared={shared} />}
      {!issue && m && way === 'in' && m.stockMilli > 0 && (
        <span className="min-w-0 text-ink-3">
          系统里已有 {formatQty(m.stockMilli)} {m.inventoryUnit}；这批要是已经算在里面，就删掉这一行
        </span>
      )}
      {dropped.length > 0 && <span className="min-w-0 text-ink-3">{sayBroken(dropped)}，当没填</span>}
      {way === 'in' && row.price.trim() && j.priceE4 === null && named && !broken('price') && <span className="text-ink-3">单价没认出来，先不带</span>}
      {!issue && m && way === 'out' && <Goes j={j} material={m} set={set} />}
      {!issue && isNew && PACKS.includes(row.unit.trim()) && <span className="min-w-0 font-semibold text-yuzu-deep">入库以后单位不能改：拆开来领的，改成最小的单位再填数量</span>}
      {isNew && !sameNo && (
        <span className="flex w-full min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5">
          <span className="w-full sm:w-72">
            <CategoryPicker categories={categories} value={j.category?.id ?? null} onChange={(c) => set({ categoryId: c.id })} placeholder="选小类（分不清先空着）" testId={`old-category-${row.no}`} />
          </span>
          {j.category ? (
            <>
              {j.guessed && <span className="text-ink-3">按名称猜的，不对就改</span>}
              <button type="button" className={LINK} onClick={() => set({ categoryId: null })}>
                分不清
              </button>
            </>
          ) : (
            <span className="text-ink-3">先给临时编号，采购选好小类再换</span>
          )}
          <FindMaterial label="系统里其实有，找一下" materials={materials} onPick={(id) => set({ pick: id })} />
        </span>
      )}
    </>
  );
}

/** 还差什么，和能一下改好的按钮 */
function Problem({ row, j, set, shared }: Omit<LineProps, 'sameNo'>) {
  const { today, materials, way } = shared;
  const issue = j.issue!;
  const m = j.material;
  const broken = (col: OldStockCol) => j.broken.some((c) => c.col === col);
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-2 font-semibold text-clay">
      <span className="flex min-w-0 items-start gap-1.5">
        <X className="mt-0.5 size-4 shrink-0" />
        {issue.text}
      </span>
      {j.convert && (
        <Button size="sm" onClick={() => set({ unit: j.convert!.unit, qty: j.convert!.qty, price: j.convert!.price, autoUnit: false })} data-testid="old-convert">
          换成 {j.convert.qty} {j.convert.unit}
        </Button>
      )}
      {broken('spec') && (
        <button type="button" className={LINK} onClick={() => set({ spec: '' })} data-testid="old-no-spec">
          没有规格
        </button>
      )}
      {((issue.kind === 'unit' && !row.unit.trim()) || broken('unit')) && m && (
        <Button size="sm" onClick={() => set({ unit: m.inventoryUnit })}>
          就按{m.inventoryUnit}
        </Button>
      )}
      {(issue.kind === 'date' || broken('date')) && (
        <>
          <Input
            type="date"
            fullWidth={false}
            max={today}
            value=""
            onChange={(e) => e.target.value && set({ date: e.target.value })}
            aria-label={`第 ${row.no} 行日期`}
            className="h-9 w-40 text-[13px]"
          />
          <button type="button" className={LINK} onClick={() => set({ date: '' })}>
            不写日期
          </button>
        </>
      )}
      {issue.kind === 'missing' && <FindMaterial label="在系统里找" materials={materials} onPick={(id) => set({ pick: id })} />}
      {issue.kind === 'server' && (
        <Button size="sm" onClick={() => set({})} data-testid="old-recheck">
          看过了，重新核对
        </Button>
      )}
      {issue.kind === 'again' && (
        <Button size="sm" onClick={() => set({ again: true })} data-testid="old-again">
          {way === 'in' ? '是另一批，加上去' : '是另一次，照样出'}
        </Button>
      )}
    </span>
  );
}

/** 出库的去处：放进部门小仓，还是领走就算用掉 */
function Goes({ j, material: m, set }: { j: Judged; material: Material; set: (p: Partial<OldRow>) => void }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-ink-3">
      <span className="min-w-0">
        总仓现有 {formatQty(m.stockMilli)} {m.inventoryUnit} · {j.used ? `${j.dept!.name}领走就算用掉` : `放进${j.dept!.name}小仓`}
      </span>
      {!m.counterUse && (
        <button type="button" className={LINK} onClick={() => set({ used: !j.used })} data-testid="old-used">
          {j.used ? '改成放进小仓' : '改成算用掉'}
        </button>
      )}
    </span>
  );
}

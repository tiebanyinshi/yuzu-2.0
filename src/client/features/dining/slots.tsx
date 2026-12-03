// 8.1.7 点单分类（餐厅 / 水吧 / 果吧，docs/DINING_V817.md）的小部件：
//   · OutletFilter：全部 / 餐厅 / 水吧 / 果吧（点单页换一处、沽清列表、台账、退菜记录）；
//   · GroupChips：这一处的小分类（果吧不分小类，不显示）；
//   · SlotBadge：「餐厅 · 酒水」「果吧」。
// 8.1.15（块 B3）：点单页只列有下单权限的出品口（allowed，不带为三处都列）。
// 旧版点单页先弹出的三个大入口（OutletEntry）8.3.24 随旧版点单删了（QM9、QM10）。

import type { ReactNode } from 'react';
import { ChefHat, Citrus, CupSoda } from 'lucide-react';
import { outletDef, slotLabel, type DiningOutlet, type DiningSlot } from '@shared/dining';
import { useDiningOutlets } from './queries';
import { cn } from '../../lib/utils';

export const OUTLET_ICONS: Record<DiningOutlet, ReactNode> = {
  restaurant: <ChefHat className="size-5" />,
  water: <CupSoda className="size-5" />,
  fruit: <Citrus className="size-5" />,
};

/** 三处各自的颜色（切换按钮上的小图标、分类小标签） */
export const OUTLET_TONE: Record<DiningOutlet, { icon: string; badge: string }> = {
  restaurant: { icon: 'bg-pine-tint text-pine', badge: 'bg-pine-tint text-pine' },
  water: { icon: 'bg-lake-soft text-lake', badge: 'bg-lake-soft text-lake' },
  fruit: { icon: 'bg-yuzu-tint text-yuzu-deep', badge: 'bg-yuzu-tint text-yuzu-deep' },
};

/** 全部 / 餐厅 / 水吧 / 果吧（withAll 为假时只有三处，点单页换一处用） */
export function OutletFilter({
  value,
  onChange,
  counts,
  testPrefix,
  withAll = true,
  size = 'md',
  allowed,
}: {
  value: DiningOutlet | null;
  onChange: (v: DiningOutlet | null) => void;
  counts?: Partial<Record<DiningOutlet | 'all', number>>;
  testPrefix: string;
  withAll?: boolean;
  size?: 'sm' | 'md';
  /** 只列这几处（8.1.15 点单页：有下单权限的出品口） */
  allowed?: readonly DiningOutlet[];
}) {
  const all = useDiningOutlets();
  const options: { key: DiningOutlet | null; label: string }[] = [
    ...(withAll ? [{ key: null, label: '全部' }] : []),
    ...all.filter((o) => !allowed || allowed.includes(o.key)).map((o) => ({ key: o.key, label: o.label })),
  ];
  return (
    <div className="grid w-full auto-cols-fr grid-flow-col items-center gap-1 rounded-lg bg-paper-2 p-1 sm:inline-flex sm:w-auto sm:flex-nowrap" role="tablist" aria-label="点单分类">
      {options.map((o) => {
        const on = value === o.key;
        const n = counts?.[o.key ?? 'all'];
        return (
          <button
            key={o.key ?? 'all'}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(o.key)}
            className={cn(
              'flex min-w-0 items-center justify-center gap-1 rounded-md font-semibold whitespace-nowrap transition-colors',
              size === 'sm' ? 'h-7 px-2.5 text-[12.5px]' : 'h-8 px-3 text-[13.5px]',
              on ? 'bg-card text-ink shadow-sm' : 'text-ink-3 hover:text-ink',
            )}
            data-testid={`${testPrefix}-outlet-${o.key ?? 'all'}`}
          >
            {o.key && <span className={cn('hidden size-5 shrink-0 items-center justify-center rounded-full min-[400px]:flex [&>svg]:size-3', OUTLET_TONE[o.key].icon)}>{OUTLET_ICONS[o.key]}</span>}
            {o.label}
            {n !== undefined && <span className="num text-[12px] font-normal text-ink-4">{n}</span>}
          </button>
        );
      })}
    </div>
  );
}

/**
 * 一处的小分类：value 为选中的（空为全部）。multiple 为真时可以多选（台账、退菜记录），否则单选（点单页、沽清列表）。
 * 果吧没有小分类，什么都不显示
 */
export function GroupChips({
  outlet,
  value,
  onChange,
  multiple = false,
  testPrefix,
  counts,
  allLabel = '全部',
}: {
  outlet: DiningOutlet;
  value: string[];
  onChange: (v: string[]) => void;
  multiple?: boolean;
  testPrefix: string;
  counts?: Record<string, number>;
  /** 「全部」那一个的字（台账、退菜记录里写「不限小类」，免得与上面那排的「全部」混） */
  allLabel?: string;
}) {
  const groups = outletDef(outlet, useDiningOutlets()).groups;
  if (groups.length === 0) return null;
  const chip = (on: boolean) =>
    cn('h-8 shrink-0 rounded-full px-3.5 text-[13px] font-semibold whitespace-nowrap transition-colors', on ? 'bg-pine text-paper' : 'bg-paper-2 text-ink-2 hover:text-ink');
  return (
    <div className="flex gap-1.5 overflow-x-auto pb-1" role="group" aria-label="小分类">
      <button type="button" aria-pressed={value.length === 0} onClick={() => onChange([])} className={chip(value.length === 0)} data-testid={`${testPrefix}-group-all`}>
        {allLabel}
      </button>
      {groups.map((g) => {
        const on = value.includes(g);
        return (
          <button
            key={g}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(multiple ? (on ? value.filter((x) => x !== g) : [...value, g]) : on ? [] : [g])}
            className={chip(on)}
            data-testid={`${testPrefix}-group-${g}`}
          >
            {g}
            {counts?.[g] !== undefined && <span className="num ml-1 text-[12px] opacity-70">{counts[g]}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** 「餐厅 · 酒水」「果吧」 */
export function SlotBadge({ slot, className }: { slot: DiningSlot; className?: string }) {
  return <span className={cn('inline-flex h-5 items-center rounded px-1.5 text-[12px] font-semibold whitespace-nowrap', OUTLET_TONE[slot.outlet].badge, className)}>{slotLabel(slot)}</span>;
}

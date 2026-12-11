// 分类下拉，一级一级选（店主 2026-12-11「这些分类需要改成下拉的样式，树状图一级一级选择」，ES34）：
// 按钮写着现在选的分类；点开是一列一列的面板——第一列是大类，点有下一级的那一项往右展开它的子类，每一列第一项是「全部 X」。
// 选中就收起；点外面、按 Esc 也收起（同顶栏的菜单，components/UserMenu 的 useDismissable）。「库存」「物品资料」两处共用。

import { useState } from 'react';
import { Check, ChevronDown, ChevronRight } from 'lucide-react';
import { cn } from '../../lib/utils';
import { useDismissable } from '../../components/UserMenu';
import { pickLabel, trailOf, type CategoryNode, type CategoryPick } from './materialCategories';

interface Props {
  tree: CategoryNode[];
  /** 「全部分类」后面写的件数 */
  total: number;
  value: CategoryPick;
  onChange: (v: CategoryPick) => void;
  disabled?: boolean;
  label?: string;
  testId: string;
  className?: string;
}

export function CategoryCascader({ tree, total, value, onChange, disabled, label = '按分类筛选', testId, className }: Props) {
  const [open, setOpenRaw] = useState(false);
  // 展开着的一串（只是看，没选）：打开时从选着的那一项的上一级起
  const [trail, setTrail] = useState<CategoryNode[]>([]);
  const setOpen = (v: boolean) => {
    if (v) {
      const t = trailOf(tree, value);
      setTrail(t.at(-1)?.children.length ? t : t.slice(0, -1));
    }
    setOpenRaw(v);
  };
  const ref = useDismissable(open, setOpenRaw);
  const text = pickLabel(tree, value);
  const pick = (v: CategoryPick) => {
    onChange(v);
    setOpenRaw(false);
  };
  const columns: { all: { value: CategoryPick; label: string; count: number }; items: CategoryNode[] }[] = [
    { all: { value: '', label: '全部分类', count: total }, items: tree },
    ...trail.map((n) => ({ all: { value: n.value, label: `全部${n.label}`, count: n.count }, items: n.children })),
  ];
  return (
    <div ref={ref} className={cn('relative', className)}>
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={`${label}：${text}`}
        title={text}
        onClick={() => setOpen(!open)}
        data-testid={testId}
        className={cn(
          'tap relative flex h-9 w-full items-center gap-2 rounded-md border bg-card pr-2.5 pl-3 text-left text-[13px] font-semibold transition-colors disabled:bg-paper-2 disabled:text-ink-3',
          open ? 'border-pine' : 'border-line-strong hover:border-ink-4',
          value ? 'text-ink' : 'text-ink-2',
        )}
      >
        <span className="min-w-0 flex-1 truncate">{text}</span>
        <ChevronDown className={cn('size-4 shrink-0 text-ink-3 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div
          role="group"
          aria-label={label}
          className="absolute top-[calc(100%+6px)] left-0 z-30 flex max-w-[calc(100vw-2.5rem)] origin-top-left animate-menu-in overflow-x-auto rounded-lg border border-line bg-card text-ink shadow-pop"
          data-testid={`${testId}-panel`}
        >
          {columns.map((col, level) => (
            <ul key={col.all.value || 'root'} className="scroll-thin max-h-80 w-[172px] shrink-0 overflow-y-auto border-r border-line/70 p-1.5 last:border-r-0" data-testid={`${testId}-col-${level}`}>
              <Item label={col.all.label} count={col.all.count} selected={value === col.all.value} onClick={() => pick(col.all.value)} testId={`${testId}-option-${col.all.value || 'all'}`} />
              {col.items.map((n) => {
                const branch = n.children.length > 0;
                const expanded = trail[level]?.value === n.value;
                return (
                  <Item
                    key={n.value}
                    label={n.label}
                    count={n.count}
                    branch={branch}
                    expanded={expanded}
                    selected={!branch && value === n.value}
                    onClick={() => (branch ? setTrail([...trail.slice(0, level), n]) : pick(n.value))}
                    testId={`${testId}-option-${n.value}`}
                  />
                );
              })}
            </ul>
          ))}
        </div>
      )}
    </div>
  );
}

function Item({
  label,
  count,
  branch,
  expanded,
  selected,
  onClick,
  testId,
}: {
  label: string;
  count: number;
  branch?: boolean;
  expanded?: boolean;
  selected: boolean;
  onClick: () => void;
  testId: string;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        aria-pressed={branch ? undefined : selected}
        aria-expanded={branch ? !!expanded : undefined}
        data-testid={testId}
        className={cn(
          'tap relative flex min-h-9 w-full items-center gap-1.5 rounded-md px-2.5 text-left text-[13px] transition-colors',
          selected ? 'bg-pine-tint font-bold text-pine' : expanded ? 'bg-paper-2 font-semibold text-ink' : 'text-ink-2 hover:bg-paper-2 hover:text-ink',
        )}
      >
        <span className="min-w-0 flex-1 truncate" title={label}>
          {label}
        </span>
        <span className="num shrink-0 text-[12px] text-ink-3">{count}</span>
        {branch ? <ChevronRight className="size-3.5 shrink-0 text-ink-3" aria-hidden /> : <Check className={cn('size-3.5 shrink-0', selected ? 'text-pine' : 'invisible')} aria-hidden />}
      </button>
    </li>
  );
}

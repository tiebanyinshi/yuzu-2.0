// 耗用单、报损单的明细（店主 2026-12-23：「打开是空白，要一样样搜；搜索框压在最下面」，docs/DEPT_ASSETS.md 第 4 节）：
// 打开就列出有库存、能用这种单的东西，直接在后面填数量，没填的不进单。部门与总仓共用。

import { useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import type { Material } from '@shared/inventory';
import { DEFAULT_MANAGE_MODE, takesConsumption, takesDamage } from '@shared/material-categories';
import { cn } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { Button, Input } from '../../components/ui';
import { useImeSearch } from '../../lib/imeSearch';
import { emptyQty, matchesMaterial, noMaterialText, QtyInput, type QtyEntry } from './inputs';
import { Qty } from './parts';

export interface FillLine {
  qty: QtyEntry;
  note: string;
  error: string | null;
  /** 填了以后还剩多少 */
  after: number | null;
  inputRef: (el: HTMLInputElement | null) => void;
}

const PAGE = 120;
const majorOf = (m: Material) => m.category.split('/')[0]!.trim() || '没归类';
const filled = (l: FillLine | undefined) => !!l?.qty.text.trim();

export function StockFill({
  kind,
  dept,
  materials,
  lines,
  locked,
  onQty,
  onNote,
}: {
  kind: 'direct_use' | 'damage';
  /** 部门小仓的单：台面日耗品领到就算用掉，不列 */
  dept: boolean;
  materials: Material[] | undefined;
  /** 已经填了的（按物料） */
  lines: Map<number, FillLine>;
  locked: boolean;
  onQty: (m: Material, qty: QtyEntry) => void;
  onNote: (m: Material, note: string) => void;
}) {
  const search = useImeSearch();
  const [major, setMajor] = useState<string | null>(null);
  const [onlyFilled, setOnlyFilled] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  // 带着进来的（从库存卡点进来的、没提交完的、退回修改的）排在前面；之后填的不挪位置
  const first = useRef(new Set(lines.keys()));
  const takes = kind === 'direct_use' ? takesConsumption : takesDamage;
  const all = useMemo(
    () =>
      (materials ?? [])
        .filter((m) => first.current.has(m.id) || (m.tracked && m.active && m.stockMilli > 0 && !(dept && m.counterUse) && takes(m.effectiveMode ?? DEFAULT_MANAGE_MODE)))
        .sort((a, b) => Number(first.current.has(b.id)) - Number(first.current.has(a.id)) || a.code.localeCompare(b.code)),
    [materials, dept, takes],
  );
  const majors = useMemo(() => [...new Set(all.map(majorOf))].sort((a, b) => (a === '没归类' ? 1 : b === '没归类' ? -1 : a.localeCompare(b, 'zh-CN'))), [all]);
  const count = all.filter((m) => filled(lines.get(m.id))).length;
  const rows = all.filter((m) => (onlyFilled ? filled(lines.get(m.id)) : (major === null || majorOf(m) === major) && matchesMaterial(m, search.query)));
  const label = kind === 'direct_use' ? '耗用数量' : '报损数量';
  const chip = (on: boolean) =>
    cn(
      'tap relative h-8 shrink-0 rounded-full border px-3 text-[12.5px] font-semibold whitespace-nowrap',
      on ? 'border-pine bg-pine text-paper' : 'border-line-strong bg-card text-ink-2 hover:border-ink-3',
    );
  return (
    <div data-testid="stock-fill">
      <div className="sticky top-0 z-10 space-y-2 rounded-t-lg border-b border-line bg-card px-4 py-3 md:px-5">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
          <Input
            {...search.bind}
            onChange={(e) => {
              search.bind.onChange(e);
              setOnlyFilled(false);
              setLimit(PAGE);
            }}
            placeholder="搜名称、编码、拼音首字母"
            aria-label="在现有的东西里找"
            className="h-10 pl-9"
            data-testid="fill-search"
          />
        </div>
        <div className="scroll-thin flex gap-1.5 overflow-x-auto overscroll-x-contain pb-0.5">
          <button type="button" aria-pressed={!onlyFilled && major === null} className={chip(!onlyFilled && major === null)} onClick={() => (setOnlyFilled(false), setMajor(null))}>
            全部 {all.length}
          </button>
          <button
            type="button"
            aria-pressed={onlyFilled}
            disabled={count === 0}
            className={cn(chip(onlyFilled), 'disabled:opacity-50')}
            onClick={() => setOnlyFilled(!onlyFilled)}
            data-testid="fill-only-filled"
          >
            已填 {count}
          </button>
          {majors.length > 1 &&
            majors.map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={!onlyFilled && major === c}
                className={chip(!onlyFilled && major === c)}
                onClick={() => {
                  setOnlyFilled(false);
                  setMajor(c);
                  setLimit(PAGE);
                }}
              >
                {c}
              </button>
            ))}
        </div>
      </div>
      {materials && rows.length === 0 && (
        <EmptyState
          art={all.length === 0 ? 'leaf' : 'search'}
          title={all.length === 0 ? (kind === 'direct_use' ? '没有要填耗用的东西' : '没有能报损的东西') : search.query ? noMaterialText(search.query).replaceAll('库存物料', '东西') : '这一类没有东西'}
          description={all.length === 0 ? '这里只列现在有库存的。' : undefined}
          className="py-8"
        />
      )}
      <ul className="divide-y divide-line/70">
        {rows.slice(0, limit).map((m) => {
          const l = lines.get(m.id);
          const on = filled(l);
          return (
            <li
              key={m.id}
              className={cn(
                'grid grid-cols-[minmax(0,1fr)_minmax(148px,190px)] items-center gap-x-3 gap-y-1.5 px-4 py-2 md:px-5 @3xl:grid-cols-[minmax(0,1fr)_200px_110px_minmax(0,0.5fr)]',
                on && (l!.error ? 'bg-clay-soft/25' : 'bg-pine/5'),
              )}
              data-testid={`fill-${m.code}`}
            >
              <span className="min-w-0">
                <span className="line-clamp-2 text-[14px] leading-snug font-bold">{m.name}</span>
                <span className="block truncate text-[12px] text-ink-3">
                  现有 <Qty milli={m.stockMilli} unit={m.inventoryUnit} className="font-semibold text-ink-2" /> · <span className="num">{m.code}</span>
                  {m.specification && ` · ${m.specification}`}
                </span>
              </span>
              <fieldset disabled={locked} className="min-w-0">
                <QtyInput label={`${m.name}${label}`} material={m} value={l?.qty ?? emptyQty()} onChange={(v) => onQty(m, v)} inputRef={l?.inputRef} dense invalid={on && !!l!.error} />
              </fieldset>
              {on ? (
                <>
                  <span className={cn('text-[12.5px] @3xl:text-right', l!.error ? 'font-semibold text-clay' : 'text-ink-3')}>
                    {l!.error ??
                      (l!.after !== null && (
                        <>
                          还剩 <Qty milli={l!.after} unit={m.inventoryUnit} className="font-bold text-ink" />
                        </>
                      ))}
                  </span>
                  <Input
                    value={l!.note}
                    onChange={(e) => onNote(m, e.target.value)}
                    disabled={locked}
                    placeholder="备注（选填）"
                    aria-label={`${m.name}备注`}
                    maxLength={100}
                    className="h-9 text-[13px]"
                  />
                </>
              ) : (
                <span className="hidden @3xl:col-span-2 @3xl:block" />
              )}
            </li>
          );
        })}
      </ul>
      {rows.length > limit && (
        <div className="border-t border-line p-2 text-center">
          <Button variant="ghost" onClick={() => setLimit(limit + PAGE)}>
            还有 {rows.length - limit} 样，接着列
          </Button>
        </div>
      )}
    </div>
  );
}

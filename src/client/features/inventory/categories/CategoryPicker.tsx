// 选小类：点开是按大类排的一列，能搜编码、名称、释义、包含内容；每一项下面直接写着释义和包含内容，不用记「这样东西算哪一类」。
// 新增 / 编辑 SKU、整批归类、批量改小类共用。
import { useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import { MANAGE_MODE_LABELS, majorCodeOf, type MaterialCategory } from '@shared/material-categories';
import { matchesQuery, normalizeQuery } from '@shared/pinyin-initials';
import { useDropPlacement } from '../../../lib/dropPlacement';
import { autoFocusOn } from '../../../lib/keysMode';
import { cn } from '../../../lib/utils';
import { useDismissable } from '../../../components/UserMenu';
import { useImeSearch } from '../../../lib/imeSearch';

export function CategoryPicker({
  categories,
  value,
  onChange,
  label = '小类',
  placeholder = '请选小类',
  disabled,
  id,
  testId,
}: {
  categories: readonly MaterialCategory[];
  value: number | null;
  onChange: (c: MaterialCategory) => void;
  label?: string;
  placeholder?: string;
  disabled?: boolean;
  id?: string;
  testId: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useDismissable(open, setOpen);
  const place = useDropPlacement(open, ref, 360);
  const listId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const search = useImeSearch();
  const current = categories.find((c) => c.id === value);
  const q = normalizeQuery(search.query);
  // 停用的不给新选；现在就归在停用小类里的照样列着，免得像没选
  const list = useMemo(() => categories.filter((c) => (c.active || c.id === value) && matchesQuery(q, [`${c.code}${c.majorName}${c.name}`, c.name, c.definition, c.contents])), [categories, q, value]);
  const pick = (c: MaterialCategory) => {
    onChange(c);
    setOpen(false);
  };
  return (
    <div
      ref={ref}
      className="relative"
      onKeyDown={(e) => {
        // Esc 只收起这个下拉：放过去会把外面的窗口也关掉，填好的内容就没了
        if (e.key !== 'Escape' || !open) return;
        e.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }}
    >
      <button
        ref={button}
        type="button"
        id={id}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label}：${current ? `${current.code} ${current.name}` : placeholder}`}
        onClick={() => {
          search.set('');
          setOpen(!open);
        }}
        data-testid={testId}
        className={cn(
          'flex min-h-11 w-full items-center gap-2 rounded-md border bg-card px-3 text-left text-[14px] transition-colors disabled:bg-paper-2 disabled:text-ink-3',
          open ? 'border-pine' : 'border-line-strong hover:border-ink-4',
        )}
      >
        <span className={cn('min-w-0 flex-1 truncate', current ? 'font-semibold text-ink' : 'text-ink-3')}>
          {current ? (
            <>
              <span className="num mr-1.5 text-ink-3">{current.code}</span>
              {current.majorName} / {current.name}
              {!current.active && '（已停用）'}
            </>
          ) : (
            placeholder
          )}
        </span>
        <ChevronDown className={cn('size-4 shrink-0 text-ink-3 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div
          data-drop={place.up ? 'up' : 'down'}
          style={{ maxHeight: place.maxHeight }}
          className={cn(
            'absolute right-0 left-0 z-30 flex min-w-[260px] animate-menu-in flex-col rounded-lg border border-line bg-card shadow-pop',
            place.up ? 'bottom-[calc(100%+6px)] origin-bottom' : 'top-[calc(100%+6px)] origin-top',
          )}
        >
          <div className="relative border-b border-line p-1.5">
            <Search className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
            <input
              autoFocus={autoFocusOn()}
              {...search.bind}
              placeholder="搜名称、编码、包含内容"
              aria-label="搜小类"
              aria-controls={listId}
              className="h-10 w-full rounded-md bg-paper-2/60 pr-3 pl-8 text-[14px] outline-none focus:bg-paper-2"
              data-testid={`${testId}-search`}
            />
          </div>
          <ul id={listId} role="listbox" aria-label={label} className="scroll-thin min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
            {list.length === 0 && <li className="px-3 py-6 text-center text-[13px] text-ink-3">没有符合的小类</li>}
            {list.map((c, i) => (
              <li key={c.id}>
                {(i === 0 || majorCodeOf(list[i - 1]!.code) !== majorCodeOf(c.code)) && (
                  <p className="px-2.5 pt-2 pb-1 text-[12px] font-semibold text-ink-3">
                    {majorCodeOf(c.code)} {c.majorName}
                  </p>
                )}
                <button
                  type="button"
                  role="option"
                  aria-selected={c.id === value}
                  onClick={() => pick(c)}
                  data-testid={`${testId}-${c.code}`}
                  className={cn('flex min-h-11 w-full items-start gap-2 rounded-md px-2.5 py-2 text-left transition-colors', c.id === value ? 'bg-pine-tint' : 'hover:bg-paper-2')}
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-baseline gap-x-2 text-[14px] font-semibold">
                      <span className="num text-ink-3">{c.code}</span>
                      {c.name}
                      <span className="text-[12px] font-normal text-ink-3">{MANAGE_MODE_LABELS[c.manageMode]}</span>
                    </span>
                    {(c.definition || c.contents) && (
                      <span className="block text-[12.5px] leading-snug [overflow-wrap:anywhere] text-ink-3">{[c.definition, c.contents && `包含：${c.contents}`].filter(Boolean).join('；')}</span>
                    )}
                  </span>
                  <Check className={cn('mt-1 size-4 shrink-0', c.id === value ? 'text-pine' : 'invisible')} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

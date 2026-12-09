// 点单页的分类切换（价目表重做第一批，PC19）：「全部」+ 各分类（价目表的名称与顺序），横向滚动；前台开单、房态中心登记、房态点单共用。
// 点选某一类只显示这一类，默认「全部」。

// 12.08 第 3 批：分类的数字快捷键（后台可改，没设过的按先后 1–9）——Alt + 数字随时能切，焦点不在输入框时直接按数字也行（bareDigits）；0 是「全部」。
// 选选项时数字键是选第几个（房态问一句），那边用「/数字」隔开（TK14），这里只在分类切换出现时才接键。

import { useEffect, useRef } from 'react';
import type { ItemCategoryTab } from '@shared/catalog';
import { cn, isTypingTarget } from '../lib/utils';

export const ALL_CATEGORIES = '*';

/** 按键对应的数字（主键盘、小键盘都认）；不是数字为 null */
const digitOf = (e: KeyboardEvent) => {
  const m = /^(?:Digit|Numpad)(\d)$/.exec(e.code);
  return m ? m[1]! : /^\d$/.test(e.key) ? e.key : null;
};

export function CategoryTabs({
  tabs,
  value,
  onChange,
  total,
  testId = 'category-tabs',
  hotkeys,
  bareDigits = false,
}: {
  tabs: ItemCategoryTab[];
  value: string;
  onChange: (key: string) => void;
  total?: number;
  testId?: string;
  /** 分类 → 数字键（categoryHotkeyMap）；不给就没有快捷键 */
  hotkeys?: Map<string, string>;
  /** 焦点不在输入框时直接按数字就切（弹窗里用；嵌在别的页里只认 Alt + 数字） */
  bareDigits?: boolean;
}) {
  const all = [{ key: ALL_CATEGORIES, label: '全部', group: '', count: total ?? tabs.reduce((n, t) => n + t.count, 0) }, ...tabs];
  const live = useRef({ hotkeys, onChange, bareDigits });
  live.current = { hotkeys, onChange, bareDigits };
  const on = !!hotkeys && hotkeys.size > 0;
  useEffect(() => {
    if (!on) return;
    const onKey = (e: KeyboardEvent) => {
      const { hotkeys: keys, onChange: pick, bareDigits: bare } = live.current;
      if (!keys || e.ctrlKey || e.metaKey || e.repeat) return;
      if (!e.altKey && (!bare || isTypingTarget(e.target))) return;
      const d = digitOf(e);
      if (d === null) return;
      const key = d === '0' ? ALL_CATEGORIES : [...keys].find(([, k]) => k === d)?.[0];
      if (!key) return;
      e.preventDefault();
      e.stopPropagation();
      pick(key);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [on]);
  return (
    <div className="scroll-thin -mx-1 mb-3 flex gap-1.5 overflow-x-auto px-1 pb-1" role="group" aria-label="分类" data-testid={testId}>
      {all.map((c) => (
        <button
          key={c.key}
          type="button"
          aria-pressed={value === c.key}
          aria-keyshortcuts={on ? `Alt+${c.key === ALL_CATEGORIES ? '0' : (hotkeys!.get(c.key) ?? '')}` : undefined}
          onClick={() => onChange(c.key)}
          data-testid="category-tab"
          className={cn('tap relative h-8 shrink-0 rounded-full px-3.5 text-[13px] font-semibold transition-colors', value === c.key ? 'bg-pine text-paper' : 'bg-paper-2 text-ink-2 hover:bg-paper-3')}
        >
          {on && (c.key === ALL_CATEGORIES || hotkeys!.has(c.key)) && (
            <kbd aria-hidden className={cn('num mr-1 text-[12px] font-bold', value === c.key ? 'text-paper/80' : 'text-ink-3')} data-testid="category-tab-key">
              {c.key === ALL_CATEGORIES ? '0' : hotkeys!.get(c.key)}
            </kbd>
          )}
          {c.label}
          <span aria-hidden className={cn('ml-1 text-[12px] font-normal', value === c.key ? 'text-paper/80' : 'text-ink-3')}>
            {c.count}
          </span>
        </button>
      ))}
    </div>
  );
}

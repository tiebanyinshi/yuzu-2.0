import { useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { useDropPlacement } from '../../lib/dropPlacement';
import { composing } from '../../lib/keymap';
import { cn } from '../../lib/utils';

/**
 * 物料搜索框（单据页的「添加物料」、入库页的物品栏）下拉的开合与键盘：点外面收起，↑↓ 移动，回车交给 onEnter，
 * Esc 只收下拉、不关外面的弹窗；换了字从第一项选起。input、list 两份属性分别铺到输入框和下拉上。
 * 这两个框都在页面底部：下面放不下就往上翻，不被底部操作条盖住（lib/dropPlacement）。
 */
export function useMaterialCombo({
  q,
  setQ,
  count,
  drawable = true,
  requireChoice = false,
  maxHeight,
  onEnter,
}: {
  q: string;
  setQ: (q: string) => void;
  /** 现在有几项可选 */
  count: number;
  /** 打开着时下拉里有没有东西可画 */
  drawable?: boolean;
  /** 多个档案可能混淆时，按方向键或点击明确选择，不预选第一条。 */
  requireChoice?: boolean;
  maxHeight: number;
  onEnter: (cursor: number, open: boolean) => void;
}) {
  const [open, setOpen] = useState(!!q);
  const initial = requireChoice ? -1 : 0;
  const [cursor, setCursor] = useState(initial);
  const listId = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const place = useDropPlacement(open && drawable, wrap, maxHeight);
  useLayoutEffect(() => setCursor(initial), [initial, q]);
  // 只滚动下拉框，不能让整张收货单跟着方向键跳动。
  useLayoutEffect(() => {
    if (!open) return;
    const box = document.getElementById(listId);
    if (!box) return;
    const item = box.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!item || cursor <= 0) box.scrollTop = 0;
    else if (item.offsetTop < box.scrollTop) box.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = item.offsetTop + item.offsetHeight - box.clientHeight;
  }, [listId, open, cursor, count, place.maxHeight, q]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const onKeyDown = (e: KeyboardEvent) => {
    if (composing(e.nativeEvent)) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setCursor((c) => Math.min(c + 1, count - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setCursor((c) => Math.max(c - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      onEnter(cursor, open);
    } else if (e.key === 'Escape' && open) {
      e.stopPropagation();
      setOpen(false);
    }
  };
  return {
    open,
    setOpen,
    cursor,
    setCursor,
    wrap,
    input: {
      value: q,
      onChange: (e: ChangeEvent<HTMLInputElement>) => {
        setQ(e.target.value);
        setOpen(true);
      },
      onFocus: () => setOpen(true),
      onKeyDown,
      role: 'combobox',
      'aria-expanded': open,
      'aria-controls': listId,
      'aria-autocomplete': 'list',
      'aria-label': '添加物料',
    } as const,
    list: {
      id: listId,
      role: 'listbox',
      'data-drop': place.up ? 'up' : 'down',
      style: { maxHeight: place.maxHeight },
      className: cn(
        'scroll-thin absolute right-0 left-0 z-30 animate-rise overflow-y-auto overscroll-contain rounded-lg border border-line bg-card p-1.5 shadow-pop',
        place.up ? 'bottom-[calc(100%+6px)]' : 'top-[calc(100%+6px)]',
      ),
    },
  };
}

// 「分类与版面」每个位置选菜的下拉（店主 2026-12-13 转来品牌部《品牌部菜单需求》，docs/EMENU_DISH_POOL_1213.md）：
//   · 点开是一个下拉：顶上按名称搜（中文、英文、拼音首字母、编码都认），默认只列这一页所在分类的餐段里卖的菜，可以切到「全部上架的」；
//   · 列的是「后台 → 餐饮 → 菜品管理」里上架的菜（@shared/emenu-dish-pool）：还没上过平板的标「没上平板」，
//     选它时门店系统给它建一张卡（POST /api/admin/emenu/dishes/from-item：同一道菜再点一次拿回同一张，不会建两份）再放进这个位置；
//   · 下面写明菜从哪来、没有的去哪上架（新标签页打开菜品管理，那边上架以后这边马上跟上，tabSignal.ts）。
// 菜品理顺第 2 批（店主 2026-12-13 LS11，docs/DISH_UNIFY.md 第 4 节）：拼音首字母、SKU 编码也搜得到；每项带小图、出品口 · 编码、
//   「已在 中式午餐 第 2 页」/「没上平板」；位置上放着菜时底下有「从平板撤下…」（原「菜品图文」里的删菜）。
// 英文不齐的（MU13、MU44）灰着、写「缺英文：去补」（与「待上平板」一个样子），点了、按回车都不放，说清缺什么；已经在页上的照旧能挪。
//   补好英文以后不用刷新：同一台电脑的别的标签页改了马上跟上，别的电脑改的 15 秒内跟上。
// 浮层挂在 body 上（fixed 定位）：卡片、页面进场动画的位移不会把它裁掉或挪歪。键盘：↑↓ 选、回车定（输入法选字的回车不算）、Esc 收起。

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, ExternalLink, ImageOff, Loader2, Search } from 'lucide-react';
import type { EmenuDishAdmin } from '@shared/emenu';
import { poolBlocked, searchDishPool, type EmenuPoolEntry, type EmenuPoolScope } from '@shared/emenu-dish-pool';
import { formatYuan } from '@shared/money';
import { composing } from '../../lib/keymap';
import { cn } from '../../lib/utils';
import { DishManageLink } from '../../components/DishManageLink';
import { Badge, Input, Segmented } from '../../components/ui';
import { useKeyedSubmit } from '../../lib/useSubmit';

/** 菜品管理在后台的地址（新标签页打开，这边没保存的版面留着） */
export const DISH_ADMIN_PATH = '/admin/dining/dishes';
/** 英文在这里补（菜品图文，MU3；也是新标签页打开） */
const DISH_MEDIA_PATH = '/admin/emenu/dishes';

const pricesText = (prices: number[]) => prices.map((p) => formatYuan(p)).join(' / ');

/** 放在位置上的那道菜现在怎么了（不在菜池里的原因）；在菜池里的为 null */
export function pickedNote(dish: EmenuDishAdmin | undefined): string | null {
  if (!dish) return null;
  if (!dish.active) return '已停用';
  return dish.specs.some((s) => s.orderable) ? null : '已下架';
}

export function DishSlotPicker({
  label,
  testId,
  value,
  picked,
  pool,
  periodText,
  placed,
  onChange,
  onPickItem,
  onWithdraw,
}: {
  /** 读屏念的名字：「第 1 页位置 2」 */
  label: string;
  testId: string;
  value: number | null;
  /** 位置上现在放的那道菜（可能已经下架、停用） */
  picked: EmenuDishAdmin | undefined;
  pool: EmenuPoolEntry[];
  /** 这一页所在分类的餐段（「午餐、晚餐」）；null 为全天、不筛 */
  periodText: string | null;
  /** 每张卡排在哪几页（placementsOf） */
  placed: Map<number, string[]>;
  onChange: (dishId: number | null) => void;
  /** 选了还没配图文的菜：建好图文并放进这个位置；没建成抛错（页面上写原因） */
  onPickItem: (itemId: number) => Promise<void>;
  /** 「从平板撤下…」：各页都拿掉这道菜（问一句再撤） */
  onWithdraw: (dish: EmenuDishAdmin) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [scope, setScope] = useState<EmenuPoolScope>('period');
  const [cursor, setCursor] = useState(0);
  const { busy, error, setError, submit } = useKeyedSubmit<string>((e) => (e instanceof Error ? e.message : String(e)));
  const [place, setPlace] = useState<CSSProperties | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const listId = useId();
  const filtered = periodText !== null;
  const effectiveScope: EmenuPoolScope = filtered ? scope : 'all';
  const list = useMemo(() => searchDishPool(pool, q, effectiveScope), [pool, q, effectiveScope]);
  // 搜索没结果时，看看全部上架的里有没有（给一个「在全部上架的里找」）
  const elsewhere = useMemo(() => (effectiveScope === 'period' && list.length === 0 && q.trim() ? searchDishPool(pool, q, 'all').length : 0), [pool, q, effectiveScope, list.length]);
  const inPeriod = useMemo(() => pool.filter((e) => e.inPeriod).length, [pool]);
  // 选项：第一项「空着」，后面是菜
  const options: (EmenuPoolEntry | null)[] = [null, ...list];
  const note = pickedNote(picked);
  // 已经排在哪几页（还没有卡的、卡哪一页都没排的为 null，标「没上平板」）
  const placeText = (e: EmenuPoolEntry) => {
    const where = e.kind === 'dish' ? (placed.get(e.id) ?? []) : [];
    return where.length ? `已在 ${where[0]}${where.length > 1 ? ` 等 ${where.length} 处` : ''}` : null;
  };

  // 英文不齐、还没上过这份菜单的不能放（这个位置上现在放着的那道不算）
  const blockedWhy = (e: EmenuPoolEntry) => (e.kind === 'dish' && e.id === value ? null : poolBlocked(e, placed));

  const close = (refocus = true) => {
    setOpen(false);
    setQ('');
    setError(null);
    if (refocus) trigger.current?.focus();
  };
  const show = () => {
    setScope('period');
    setCursor(0);
    setError(null);
    setOpen(true);
  };

  // 定位：按钮下面（下面放不下时放上面），宽至少 340、不出屏幕；滚动、改窗口大小时跟着挪
  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const r = trigger.current?.getBoundingClientRect();
      if (!r) return;
      const width = Math.min(Math.max(r.width, 340), window.innerWidth - 16);
      const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
      const below = window.innerHeight - r.bottom - 12;
      const above = r.top - 12;
      const up = below < 260 && above > below;
      const maxHeight = Math.min(440, up ? above : below);
      setPlace(up ? { left, width, bottom: window.innerHeight - r.top + 4, maxHeight } : { left, width, top: r.bottom + 4, maxHeight });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open]);

  // 点到外面收起（按钮自己、浮层里面不算）；焦点不在搜索框里（点过「在全部上架的里找」）时 Esc 也收起
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !trigger.current?.contains(t)) close(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) close();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', esc);
    };
  });

  useEffect(() => setCursor(0), [q, scope]);
  // 光标那一项滚进视野
  useEffect(() => {
    if (open) document.getElementById(`${listId}-${cursor}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, cursor, listId]);

  const choose = async (e: EmenuPoolEntry | null) => {
    if (busy) return;
    if (!e) {
      onChange(null);
      close();
      return;
    }
    const why = blockedWhy(e);
    if (why) {
      setError(`「${e.name}」${why}：先在「菜品图文」补齐英文，才能放上平板`);
      return;
    }
    if (e.kind === 'dish') {
      onChange(e.id);
      close();
      return;
    }
    await submit(e.key, async () => {
      // 建好以后由版面那边按「现在」的草稿放进这个位置（等的时候别处的改动不被盖掉）
      await onPickItem(e.id);
      close();
    });
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        onClick={() => (open ? close() : show())}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            show();
          }
        }}
        className={cn(
          'tap relative flex h-10 w-full min-w-0 items-center gap-2 rounded-md border border-line-strong bg-card pr-2.5 pl-3.5 text-left text-[13.5px] transition-colors hover:border-ink-4',
          open && 'border-pine',
        )}
        data-testid={testId}
        data-value={value ?? ''}
      >
        <span className={cn('min-w-0 flex-1 truncate', !picked && 'text-ink-3')}>
          {picked ? (
            <>
              {picked.name}
              {picked.specs.length > 0 && <span className="num text-ink-3"> · {pricesText(picked.specs.map((s) => s.price))}</span>}
            </>
          ) : (
            '（空着）'
          )}
        </span>
        {note && <Badge tone="clay">{note}</Badge>}
        <ChevronDown className={cn('size-4 shrink-0 text-ink-3 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open &&
        place &&
        createPortal(
          <div ref={panel} style={place} className="fixed z-40 flex animate-rise flex-col overflow-hidden rounded-lg border border-line bg-card shadow-pop" data-testid="emenu-admin-slot-panel">
            <div className="space-y-2 border-b border-line p-2.5">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
                <Input
                  ref={search}
                  autoFocus
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setCursor((c) => Math.min(c + 1, options.length - 1));
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setCursor((c) => Math.max(c - 1, 0));
                    } else if (e.key === 'Enter') {
                      if (composing(e)) return;
                      e.preventDefault();
                      if (options[cursor] !== undefined) void choose(options[cursor]);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      close();
                    } else if (e.key === 'Tab') {
                      // 收起，焦点回到按钮，再按默认的 Tab 走到下一项
                      close();
                    }
                  }}
                  role="combobox"
                  aria-expanded
                  aria-controls={listId}
                  aria-activedescendant={`${listId}-${cursor}`}
                  aria-autocomplete="list"
                  aria-label="按菜名、拼音首字母或编码搜"
                  autoComplete="off"
                  enterKeyHint="search"
                  placeholder="菜名、拼音首字母或编码（如 scy）"
                  className="h-10 pl-9 text-[13.5px]"
                  data-testid="emenu-admin-slot-search"
                />
              </div>
              {filtered && (
                <Segmented
                  ariaLabel="列哪些菜"
                  size="sm"
                  value={scope}
                  onChange={setScope}
                  className="flex w-full"
                  options={[
                    { value: 'period', label: `只看${periodText}（${inPeriod}）` },
                    { value: 'all', label: `全部上架的（${pool.length}）` },
                  ]}
                />
              )}
            </div>
            <ul id={listId} role="listbox" aria-label={label} className="scroll-thin min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
              {options.map((e, i) => {
                const on = e ? e.kind === 'dish' && e.id === value : value === null;
                const why = e ? blockedWhy(e) : null;
                return (
                  <li
                    key={e?.key ?? 'empty'}
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={on}
                    aria-disabled={busy !== null || why !== null || undefined}
                    onPointerDown={(ev) => ev.preventDefault()}
                    onPointerMove={() => setCursor(i)}
                    onClick={() => void choose(e)}
                    className={cn('flex min-h-11 cursor-pointer touch-manipulation items-center gap-2 rounded-md px-2.5 py-1.5', i === cursor && 'bg-pine-tint')}
                    data-testid={e ? `emenu-admin-slot-option-${e.key}` : 'emenu-admin-slot-option-empty'}
                  >
                    {e &&
                      (e.imageUrl ? (
                        <img src={e.imageUrl} alt="" loading="lazy" className="size-9 shrink-0 rounded-md border border-line object-cover" />
                      ) : (
                        <span className="flex size-9 shrink-0 items-center justify-center rounded-md border border-dashed border-line-strong text-ink-4">
                          <ImageOff className="size-3.5" aria-hidden />
                        </span>
                      ))}
                    <span className="min-w-0 flex-1">
                      {e ? (
                        <>
                          <span className={cn('block truncate text-[13.5px] font-semibold', why && 'text-ink-4')}>{e.name}</span>
                          <span className={cn('mt-0.5 flex flex-wrap items-center gap-1 text-[12px]', why ? 'text-ink-4' : 'text-ink-3')}>
                            {e.detail && <span className="max-w-full truncate">{e.detail}</span>}
                            {e.nameEn && <span className="max-w-full truncate">{e.nameEn}</span>}
                            {placeText(e) ? (
                              <span className="max-w-full truncate" title={(placed.get(e.id) ?? []).join('、')}>
                                {placeText(e)}
                              </span>
                            ) : (
                              <Badge tone="lake">没上平板</Badge>
                            )}
                            {!e.inPeriod && <Badge>不在{periodText}</Badge>}
                            {why && (
                              <a href={DISH_MEDIA_PATH} target="_blank" rel="noreferrer" title={why} onClick={(ev) => ev.stopPropagation()} className="tap relative font-semibold text-clay underline">
                                缺英文：去补
                              </a>
                            )}
                          </span>
                        </>
                      ) : (
                        <span className="text-[13.5px] text-ink-3">（空着）</span>
                      )}
                    </span>
                    {e && <span className={cn('num shrink-0 text-[12.5px]', why ? 'text-ink-4' : 'text-ink-2')}>{pricesText(e.prices)}</span>}
                    {busy === e?.key ? (
                      <Loader2 className="size-4 shrink-0 animate-spin text-pine" aria-label="正在放上平板" />
                    ) : on ? (
                      <Check className="size-4 shrink-0 text-pine" aria-label="现在放的" />
                    ) : (
                      <span className="size-4 shrink-0" aria-hidden />
                    )}
                  </li>
                );
              })}
              {list.length === 0 && (
                <li className="px-3 py-4 text-center text-[12.5px] leading-relaxed text-ink-3" data-testid="emenu-admin-slot-none">
                  {pool.length === 0 ? '菜品管理里还没有上架的菜（或都没挂启用的出品档口）。' : q.trim() ? `没找到「${q.trim()}」。` : `${periodText}没有上架的菜。`}
                  {elsewhere > 0 ? (
                    <button
                      type="button"
                      className="tap relative ml-1 font-semibold text-pine underline-offset-2 hover:underline"
                      onClick={() => {
                        setScope('all');
                        search.current?.focus();
                      }}
                      data-testid="emenu-admin-slot-widen"
                    >
                      在全部上架的里找（{elsewhere} 道）
                    </button>
                  ) : (
                    <span className="block">菜要先在「餐饮 → 菜品管理」里上架，上架以后这里自动出现。</span>
                  )}
                </li>
              )}
            </ul>
            {error && (
              <p className="border-t border-line bg-clay-soft px-3 py-2 text-[12.5px] font-semibold text-clay" role="alert" data-testid="emenu-admin-slot-error">
                {error}
              </p>
            )}
            {picked && (
              <div className="flex items-center gap-2 border-t border-line px-3 py-1.5 text-[12.5px]">
                <span className="min-w-0 flex-1 truncate text-ink-3">现在放的是「{picked.name}」</span>
                {/* 版面草稿还没保存：开新标签页（和下面「去上架」一样） */}
                {picked.specs[0] && !picked.gone && <DishManageLink from="分类与版面" dish={picked.specs[0].itemId} newTab className="shrink-0" />}
                <button
                  type="button"
                  className="tap relative min-h-11 shrink-0 px-1 font-semibold text-clay hover:underline"
                  onClick={() => {
                    close(false);
                    onWithdraw(picked);
                  }}
                  data-testid="emenu-admin-slot-withdraw"
                >
                  从平板撤下…
                </button>
              </div>
            )}
            <p className="flex items-center gap-1 border-t border-line px-3 py-2 text-[12px] text-ink-3">
              <span className="min-w-0 flex-1">菜来自「餐饮 → 菜品管理」里上架的菜</span>
              <a href={DISH_ADMIN_PATH} target="_blank" rel="noreferrer" className="tap relative inline-flex shrink-0 items-center gap-1 font-semibold text-pine hover:underline">
                去上架 <ExternalLink className="size-3.5" aria-hidden />
              </a>
            </p>
          </div>,
          document.body,
        )}
    </>
  );
}

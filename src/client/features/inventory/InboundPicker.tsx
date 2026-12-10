// 入库物品输入栏（店主 2026-12-07《库存入库功能优化需求说明》P01、P03，docs/INBOUND.md 第 3 节）：
//   · 输入名称 / 编号模糊查找，下拉列出名称、编号、规格、条形码、单位，点一下（或回车）带入一行；
//   · 扫码枪扫条形码（或输入完整的编号）回车：精确命中一条直接带入，不用再点；
//   · 查找范围只有物料档案：查不到时提示「物品未建档，请先到物品档案建档」，有维护档案权限的给「去建档」入口，
//     建好档回到入库页，原来输入的内容还在（搜索框的字放在本机会话里，表单本身照旧存本机草稿）；
//   · 扫码防串：焦点在别的输入框（数量、单价……）时扫进来的一串字符撤回原样，改交给这一栏查（useScanCapture）。

import { forwardRef, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { FilePlus2, Plus, ScanLine, Search } from 'lucide-react';
import { MATERIAL_ARCHIVE_PATH } from '@shared/erp';
import type { Material } from '@shared/inventory';
import { feedScanKey, searchMaterials, type ScanBurst } from '@shared/inbound';
import { cn } from '../../lib/utils';

/** 去建档以前搜索框里的字（回来时放回去，IB10） */
const PENDING_KEY = 'yuzu.inbound.pendingQuery';

export function readPendingQuery(): string {
  try {
    return sessionStorage.getItem(PENDING_KEY) ?? '';
  } catch {
    return '';
  }
}
function writePendingQuery(q: string | null) {
  try {
    if (q) sessionStorage.setItem(PENDING_KEY, q);
    else sessionStorage.removeItem(PENDING_KEY);
  } catch {
    // 无痕模式存不了就算了：表单本身另有本机草稿
  }
}

/** 去建档的地址：带上名称或条码与回来的地址（物料档案的新增会预填、建好后回到这里） */
export function createMaterialLink(q: string, returnTo: string) {
  const text = q.trim();
  const looksLikeCode = /^[0-9A-Za-z-]{4,32}$/.test(text) && /\d/.test(text);
  const p = new URLSearchParams({ new: '1', return: returnTo });
  if (looksLikeCode) p.set('barcode', text);
  else if (text) p.set('name', text);
  return `${MATERIAL_ARCHIVE_PATH}?${p.toString()}`;
}

export interface InboundPickerHandle {
  focus: () => void;
  /** 扫码枪在别的输入框里扫到的码交给这一栏处理 */
  scan: (code: string) => void;
}

export const InboundPicker = forwardRef<
  InboundPickerHandle,
  {
    materials: Material[];
    /** barcode：扫码（或输入的正是条形码）带入时扫到的码，保存时服务端核对与档案一致 */
    onPick: (m: Material, o: { barcode: string | null }) => void;
    /** 已在单据里的行数（同一物品可以再加一行，放不同货架） */
    countOf?: (materialId: number) => number;
    /** 有维护档案权限（inventory.master）才给「去建档」 */
    canCreate: boolean;
    /** 建好档回来的地址 */
    returnTo: string;
    /** 回到页面时放回去的字 */
    initialQuery?: string;
    className?: string;
  }
>(function InboundPicker({ materials, onPick, countOf, canCreate, returnTo, initialQuery = '', className }, ref) {
  const [q, setQ] = useState(initialQuery);
  const [open, setOpen] = useState(!!initialQuery);
  const [cursor, setCursor] = useState(0);
  const listId = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const result = useMemo(() => searchMaterials(materials, q), [materials, q]);
  const list = result.list;
  const notFound = q.trim() !== '' && list.length === 0;

  useEffect(() => setCursor(0), [q]);
  useEffect(() => {
    if (initialQuery) writePendingQuery(null);
  }, [initialQuery]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const pick = (m: Material | undefined, scanned: string | null) => {
    if (!m) return;
    onPick(m, { barcode: scanned ?? (m.barcode && m.barcode.toLowerCase() === q.trim().toLowerCase() ? m.barcode : null) });
    setQ('');
    setOpen(false);
  };
  /** 回车 / 扫码：精确命中（条码或编号）只有一条就直接带入；不然打开下拉让人选 */
  const submit = (text: string, scanned: boolean) => {
    const hit = searchMaterials(materials, text);
    if (hit.exact.length === 1) {
      const m = hit.exact[0]!;
      pick(m, m.barcode && m.barcode.toLowerCase() === text.trim().toLowerCase() ? m.barcode : null);
      return;
    }
    setQ(text);
    setOpen(true);
    if (!scanned && hit.list.length > 0) pick(hit.list[cursor] ?? hit.list[0], null);
  };

  useImperativeHandle(ref, () => ({
    focus: () => input.current?.focus(),
    scan: (code: string) => {
      input.current?.focus();
      submit(code, true);
    },
  }));

  return (
    <div ref={wrap} className={cn('relative', className)}>
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
      <input
        ref={input}
        value={q}
        data-inbound-picker=""
        data-testid="inbound-picker"
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
            setCursor((c) => Math.min(c + 1, list.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setCursor((c) => Math.max(c - 1, 0));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            if (q.trim()) submit(q, false);
          } else if (e.key === 'Escape' && open) {
            e.stopPropagation();
            setOpen(false);
          }
        }}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-label="添加物料"
        autoComplete="off"
        placeholder="输入物品名称 / 编号查找，或直接扫条形码"
        className="h-11 w-full rounded-md border border-dashed border-line-strong bg-card pr-10 pl-9 text-[14px] outline-none transition-colors placeholder:text-ink-4 hover:border-ink-4 focus:border-solid focus:border-pine focus:shadow-[0_0_0_3px_rgb(36_73_58/0.12)]"
      />
      <ScanLine className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-ink-4" aria-hidden />
      {open && (notFound || list.length > 0) && (
        <div
          id={listId}
          role="listbox"
          className="scroll-thin absolute top-[calc(100%+6px)] right-0 left-0 z-30 max-h-[340px] animate-rise overflow-y-auto rounded-lg border border-line bg-card p-1.5 shadow-pop"
        >
          {notFound ? (
            <div className="px-3 py-4 text-center" data-testid="inbound-not-found">
              <p className="text-[14px] font-bold text-clay">物品未建档，请先到物品档案建档</p>
              <p className="mt-1 text-[12.5px] text-ink-3">物料档案里没有「{q.trim()}」；入库只能选档案里的物品，不能临时新建。</p>
              {canCreate ? (
                <Link
                  to={createMaterialLink(q, returnTo)}
                  onClick={() => writePendingQuery(q.trim())}
                  className="tap relative mt-2.5 inline-flex h-9 items-center gap-1.5 rounded-md bg-pine px-3 text-[13px] font-bold text-paper hover:bg-pine-hover"
                  data-testid="inbound-create-material"
                >
                  <FilePlus2 className="size-4" />
                  去建档（建好自动回到这里）
                </Link>
              ) : (
                <p className="mt-2 text-[12.5px] font-semibold text-ink-2">请找采购经办（维护档案的同事）建档后再录入。</p>
              )}
            </div>
          ) : (
            <ul>
              {list.map((m, i) => {
                const n = countOf?.(m.id) ?? 0;
                return (
                  <li
                    key={m.id}
                    role="option"
                    aria-selected={i === cursor}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick(m, null)}
                    onPointerMove={() => setCursor(i)}
                    className={cn('flex cursor-pointer items-center gap-3 rounded-md px-3 py-2', i === cursor && 'bg-pine-tint')}
                    data-testid="inbound-option"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-semibold">{m.name}</span>
                      <span className="block truncate text-[12px] text-ink-3">
                        <span className="num font-semibold">{m.code}</span>
                        {m.specification && <> · {m.specification}</>}
                        {m.barcode && (
                          <>
                            {' '}
                            · 条码 <span className="num">{m.barcode}</span>
                          </>
                        )}
                      </span>
                    </span>
                    <span className="shrink-0 text-right text-[12px] text-ink-3">
                      <span className="block font-semibold text-ink-2">{m.purchaseUnit !== m.inventoryUnit ? `${m.purchaseUnit} / ${m.inventoryUnit}` : m.inventoryUnit}</span>
                      {n > 0 && <span className="block">已有 {n} 行，再加一行</span>}
                    </span>
                    {i === cursor && <Plus className="size-4 shrink-0 text-pine" />}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
});

/**
 * 扫码防串（IB11）：在页面上监听按键（捕获阶段），认出扫码枪的一串（间隔很短、以回车结束）；
 * 焦点在别的输入框时把这一串打进去的字撤回成扫之前的样子，回车不交给那个框，改把码交给 onScan。
 * 焦点就在物品输入栏（data-inbound-picker）时不管，由它自己按回车查。
 */
export function useScanCapture(onScan: (code: string) => void, enabled = true) {
  const latest = useRef(onScan);
  latest.current = onScan;
  useEffect(() => {
    if (!enabled) return;
    let burst: ScanBurst | null = null;
    let snapshot: { el: HTMLInputElement | HTMLTextAreaElement; value: string } | null = null;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-inbound-picker]')) {
        burst = null;
        snapshot = null;
        return;
      }
      const field = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target : null;
      const now = e.timeStamp || performance.now();
      const next = feedScanKey(burst, e.key, now);
      // 新开的一串：记下这个框在第一个字打进去之前的内容
      if (next.burst && next.burst !== burst && next.burst.chars.length === 1) snapshot = field ? { el: field, value: field.value } : null;
      burst = next.burst;
      if (next.code === null) return;
      e.preventDefault();
      e.stopPropagation();
      if (snapshot && snapshot.el.value !== snapshot.value) {
        const proto = snapshot.el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(snapshot.el, snapshot.value);
        snapshot.el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      snapshot = null;
      latest.current(next.code);
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [enabled]);
}

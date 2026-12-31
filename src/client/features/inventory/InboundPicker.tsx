// 入库物品输入栏（店主 2026-12-07《库存入库功能优化需求说明》P01、P03，docs/INBOUND.md 第 3 节）：
//   · 输入名称 / 编号模糊查找，下拉列出名称、编号、规格、条形码、单位，点一下（或回车）带入一行；
//   · 扫码枪扫条形码（或输入完整的编号）回车：精确命中一条直接带入，不用再点；
//   · 查找范围只有物料档案：查不到时提示「物品未建档，请先到物品档案建档」，有维护档案权限的给「去建档」入口，
//     建好档回到入库页，原来输入的内容还在（搜索框的字放在本机会话里，表单本身照旧存本机草稿）；
//   · 扫码防串：焦点在别的输入框（数量、单价……）时扫进来的一串字符撤回原样，改交给这一栏查（useScanCapture）。

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { FilePlus2, Plus, ScanLine, Search } from 'lucide-react';
import { MATERIAL_ARCHIVE_PATH } from '@shared/erp';
import type { Material } from '@shared/inventory';
import type { PoLine } from '@shared/purchasing';
import { feedScanKey, type ScanBurst } from '@shared/inbound';
import { cn } from '../../lib/utils';
import { inboundChoices, matchingCode, pickedBarcode, unitHint } from './inboundChoice';
import { PickByCategory } from './inputs';
import { useMaterialCombo } from './useMaterialCombo';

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
    dueLines?: ReadonlyMap<number, PoLine[]>;
    countOf?: (materialId: number) => number;
    /** 有维护档案权限（inventory.master）才给「去建档」 */
    canCreate: boolean;
    /** 建好档回来的地址 */
    returnTo: string;
    /** 回到页面时放回去的字 */
    initialQuery?: string;
    className?: string;
  }
>(function InboundPicker({ materials, onPick, countOf, dueLines, canCreate, returnTo, initialQuery = '', className }, ref) {
  const [q, setQ] = useState(initialQuery);
  const input = useRef<HTMLInputElement>(null);
  const { list, warning } = useMemo(() => inboundChoices(materials, q), [materials, q]);
  const notFound = q.trim() !== '' && list.length === 0;
  useEffect(() => {
    if (initialQuery) writePendingQuery(null);
  }, [initialQuery]);

  const actionHint = (m: Material) => {
    const count = countOf?.(m.id) ?? 0;
    if (!dueLines) return count ? `已有 ${count} 行，再加一行` : null;
    const matches = dueLines.get(m.id);
    if (!matches) return '无待收采购行';
    if (matches.length > 1) return '选择采购行';
    return count ? '定位采购行' : '加回采购行';
  };
  const pick = (m: Material | undefined, text: string) => {
    if (!m) return;
    onPick(m, { barcode: pickedBarcode(m, text) });
    setQ('');
    combo.setOpen(false);
  };
  const combo = useMaterialCombo({
    q,
    setQ,
    count: list.length,
    drawable: notFound || list.length > 0,
    requireChoice: !!warning,
    maxHeight: 340,
    // 唯一精确项默认排第一。已用方向键改选时，回车必须选当前高亮行。
    onEnter: (cursor, open) => {
      if (!q.trim()) return;
      if (!open) combo.setOpen(true);
      else pick(list[cursor], q);
    },
  });
  const { cursor, setCursor } = combo;

  useImperativeHandle(ref, () => ({
    focus: () => input.current?.focus(),
    scan: (code: string) => {
      input.current?.focus();
      const hit = inboundChoices(materials, code);
      if (hit.exact.length === 1) pick(hit.exact[0], code);
      else {
        setQ(code);
        setCursor(hit.warning ? -1 : 0);
        combo.setOpen(true);
      }
    },
  }));

  return (
    <div className={cn('relative flex gap-2', className)}>
      <div ref={combo.wrap} className="min-w-0 flex-1">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
          <input
            ref={input}
            {...combo.input}
            onBlur={(e) => {
              // 选行弹窗关闭时焦点经搜索框移到数量框，别让下拉菜单遮住明细。
              if (e.relatedTarget && !combo.wrap.current?.contains(e.relatedTarget)) combo.setOpen(false);
            }}
            aria-activedescendant={combo.open && list[cursor] ? `${combo.list.id}-${cursor}` : undefined}
            data-inbound-picker=""
            data-testid="inbound-picker"
            autoComplete="off"
            placeholder="搜名称、品牌、规格、编号或扫条码"
            className="h-11 w-full rounded-md border border-dashed border-line-strong bg-card pr-10 pl-9 text-[14px] outline-none transition-colors placeholder:text-ink-4 hover:border-ink-4 focus:border-solid focus:border-pine focus:shadow-[0_0_0_3px_rgb(36_73_58/0.12)]"
          />
          <ScanLine className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-ink-4" aria-hidden />
        </div>
        {combo.open && (notFound || list.length > 0) && (
          <div {...combo.list}>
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
              <ul className="@container">
                {warning && (
                  <li role="presentation" className="px-2 py-1 text-[13px] font-semibold text-clay @sm:px-3">
                    {warning}，核对规格后再选。
                  </li>
                )}
                {list.map((m, i) => {
                  const hint = actionHint(m);
                  const matches = dueLines?.get(m.id);
                  const pl = matches?.length === 1 ? matches[0] : undefined;
                  const former = matchingCode(m.formerCodes, q);
                  return (
                    <li
                      key={m.id}
                      id={`${combo.list.id}-${i}`}
                      role="option"
                      aria-selected={i === cursor}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pick(m, q)}
                      onPointerMove={() => setCursor(i)}
                      className={cn('flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 @sm:px-3 @sm:py-2', i === cursor && 'bg-pine-tint')}
                      data-testid="inbound-option"
                    >
                      <span className="min-w-0 flex-1 wrap-anywhere">
                        <span className="flex flex-wrap items-baseline gap-x-1.5 text-[14px] font-semibold @sm:gap-x-2">
                          <span>{m.name}</span>
                          {m.brand && <span className="text-[13px] text-ink-2">{m.brand}</span>}
                          {m.specification && <span className="text-pine">{m.specification}</span>}
                          <span className="ml-auto text-[13px] text-ink-2">{pl ? unitHint({ ...pl, purchaseFactorMilli: pl.factorMilli }) : dueLines ? m.inventoryUnit : unitHint(m)}</span>
                        </span>
                        <span className="flex flex-wrap gap-x-3 text-[12px] text-ink-3">
                          <span className="num font-semibold">{m.code}</span>
                          {former && (
                            <span>
                              原编号 <span className="num">{former}</span>
                            </span>
                          )}
                          {m.barcode && (
                            <span>
                              条码 <span className="num">{m.barcode}</span>
                            </span>
                          )}
                          {hint && <span className="ml-auto">{hint}</span>}
                        </span>
                      </span>
                      <Plus aria-hidden className={cn('hidden size-4 shrink-0 text-pine @sm:block', i !== cursor && 'invisible')} />
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </div>
      <PickByCategory materials={materials} onPick={(m) => onPick(m, { barcode: null })} extraOf={actionHint} />
    </div>
  );
});

/**
 * 扫码防串（IB11）：在页面上监听按键（捕获阶段），认出扫码枪的一串（间隔很短、以回车结束）；
 * 焦点在别的输入框时把这一串打进去的字撤回成扫之前的样子，回车不交给那个框，改把码交给 onScan。
 * 焦点就在物品输入栏（data-inbound-picker）、或「按分类选」弹窗的搜索框（data-scan-search）时不管，由它们自己按回车查。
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
      if (target?.closest('[data-inbound-picker], [data-scan-search]')) {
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

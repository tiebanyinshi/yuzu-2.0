import { forwardRef, useMemo, useState, type ComponentProps } from 'react';
import { LayoutList, Plus, Search } from 'lucide-react';
import type { Material } from '@shared/inventory';
import { formatQty, packText, parseQty, planQtyUnitSwitch, toBaseQty, toPurchaseQty, type QtyUnitSwitch } from '@shared/quantity';
import { pinyinInitials } from '@shared/pinyin-initials';
import { useImeSearch } from '../../lib/imeSearch';
import { composing } from '../../lib/keymap';
import { cn } from '../../lib/utils';
import { Qty } from './parts';
import { ItemPickDialog } from '../../components/ItemPicker';
import { Button } from '../../components/ui';
import { autoFocusOn } from '../../lib/keysMode';
import { useMaterialCombo } from './useMaterialCombo';

// ───────────────────────── 物料选择 ─────────────────────────

/** 搜物料：编码（换过的旧编码也认）、条码、名称、规格、分类、库位的原文，或名称的拼音首字母（拖鞋打 tx）；空格隔开的几段都要对得上 */
export function matchesMaterial(m: Pick<Material, 'code' | 'barcode' | 'name' | 'specification' | 'category' | 'formerCodes' | 'brand'> & { location?: string }, q: string) {
  const text = `${m.code} ${m.formerCodes?.join(' ') ?? ''} ${m.barcode ?? ''} ${m.name} ${m.specification} ${m.brand ?? ''} ${m.category} ${m.location ?? ''}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((part) => text.includes(part) || (/^[a-z]+$/.test(part) && pinyinInitials(m.name).includes(part)));
}

/** 搜不到时怎么写：打的是全拼的，提醒换中文或首字母 */
export const noMaterialText = (q: string) => (/^[a-z' ]{2,}$/i.test(q.trim()) ? '没有匹配的库存物料。请输中文、编码，或拼音首字母（拖鞋输 tx）' : '没有匹配的库存物料');

/** 搜索框旁边的「按分类选」：不知道叫什么的，点开先选大类再选小类（店主 2026-12-27） */
export function PickByCategory({
  materials,
  onPick,
  reasonOf,
  extraOf,
  disabled,
}: Pick<ComponentProps<typeof ItemPickDialog<Material>>, 'onPick' | 'reasonOf' | 'extraOf'> & { materials: readonly Material[]; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const usable = useMemo(() => (open ? materials.filter((m) => m.tracked && m.active) : []), [open, materials]);
  return (
    <>
      <Button variant="secondary" icon={<LayoutList className="size-4" aria-hidden />} disabled={disabled} onClick={() => setOpen(true)} className="h-11 shrink-0" data-testid="pick-by-category">
        按分类选
      </Button>
      <ItemPickDialog kind="materials" open={open} onClose={() => setOpen(false)} items={usable} onPick={onPick} reasonOf={reasonOf} extraOf={extraOf} testId="by-category" />
    </>
  );
}

/** 现有多少 */
export const stockText = (m: Material) => `现有 ${formatQty(m.stockMilli)} ${m.inventoryUnit}`;

/**
 * 物料搜索框：输入编码、名称、规格或分类筛选，↑↓ 选择，回车加入；右边「按分类选」一级一级点着找。
 * 选中后清空，焦点交给调用方（通常是该行的数量框），便于连续录入多行。
 */
export const MaterialPicker = forwardRef<
  HTMLInputElement,
  {
    materials: Material[];
    onPick: (m: Material) => void;
    /** 已在单据里的物料：灰显并提示 */
    taken?: Set<number>;
    /** 不可选的物料及原因（例如已有流水不能再录入初始库存） */
    disabledReason?: (m: Material) => string | null;
    placeholder?: string;
    className?: string;
  }
>(function MaterialPicker({ materials, onPick, taken, disabledReason, placeholder = '搜索物料：编码 / 名称 / 规格', className }, ref) {
  const search = useImeSearch();
  const q = search.query;
  const list = useMemo(() => materials.filter((m) => m.tracked && m.active && matchesMaterial(m, q)).slice(0, 40), [materials, q]);

  const reasonOf = (m: Material) => (taken?.has(m.id) ? '已在单据中' : (disabledReason?.(m) ?? null));
  const pick = (m: Material | undefined) => {
    if (!m || reasonOf(m)) return;
    onPick(m);
    search.set('');
    combo.setOpen(false);
  };
  const combo = useMaterialCombo({ q, setQ: search.set, count: list.length, maxHeight: 320, onEnter: (cursor, open) => open && pick(list[cursor]) });
  const { cursor, setCursor } = combo;

  return (
    <div className={cn('flex gap-2', className)}>
      <div ref={combo.wrap} className="relative min-w-0 flex-1">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
        <input
          ref={ref}
          {...combo.input}
          {...search.bind}
          onChange={(e) => {
            search.bind.onChange(e);
            combo.setOpen(true);
          }}
          onKeyDown={(e) => {
            if (!composing(e)) combo.input.onKeyDown(e);
          }}
          placeholder={placeholder}
          className="h-11 w-full rounded-md border border-dashed border-line-strong bg-card pr-3 pl-9 text-[14px] outline-none transition-colors placeholder:text-ink-4 hover:border-ink-4 focus:border-solid focus:border-pine focus:shadow-[0_0_0_3px_rgb(36_73_58/0.12)]"
        />
        {combo.open && (
          <ul {...combo.list}>
            {list.length === 0 && <li className="px-3 py-6 text-center text-[13px] text-ink-3">{noMaterialText(q)}</li>}
            {list.map((m, i) => {
              const reason = reasonOf(m);
              return (
                <li
                  key={m.id}
                  role="option"
                  aria-selected={i === cursor}
                  aria-disabled={!!reason}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(m)}
                  onPointerMove={() => setCursor(i)}
                  className={cn('flex cursor-pointer items-center gap-3 rounded-md px-3 py-2', i === cursor && !reason && 'bg-pine-tint', reason && 'cursor-not-allowed opacity-55')}
                >
                  {/* 编码长短不一（M001、供应链的 10 位，最长 16 位）：和收货页的物品栏一样放在名称下面，不给它单独留一列固定宽 */}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-semibold" title={m.name}>
                      {m.name}
                    </span>
                    <span className="block truncate text-[12px] text-ink-3">
                      <span className="num font-semibold">{m.code}</span>
                      {(m.specification || m.category) && <> · {m.specification || m.category}</>}
                    </span>
                  </span>
                  {reason ? (
                    <span className="shrink-0 text-[12px] text-ink-3">{reason}</span>
                  ) : (
                    <span className="shrink-0 text-right">
                      <Qty milli={m.stockMilli} unit={m.inventoryUnit} className={cn('text-[13px] font-bold', m.isLow && 'text-clay')} />
                      {m.isLow && <span className="block text-[12px] font-semibold text-clay">低于提醒</span>}
                    </span>
                  )}
                  {!reason && i === cursor && <Plus className="size-4 shrink-0 text-pine" />}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <PickByCategory materials={materials} onPick={onPick} reasonOf={reasonOf} extraOf={stockText} />
    </div>
  );
});

// ───────────────────────── 数量输入（库存单位 / 采购单位） ─────────────────────────

export interface QtyEntry {
  text: string;
  /** base = 库存单位；pack = 采购单位 */
  unit: 'base' | 'pack';
}

export const emptyQty = (unit: QtyEntry['unit'] = 'base'): QtyEntry => ({ text: '', unit });

export function qtyEntryFromMilli(milli: number | null, m: Pick<Material, 'purchaseFactorMilli'>, unit: QtyEntry['unit'] = 'base'): QtyEntry {
  if (milli === null) return emptyQty(unit);
  if (unit === 'pack') {
    const packs = toPurchaseQty(milli, m.purchaseFactorMilli);
    if (packs !== null) return { text: formatQty(packs).replace(/,/g, ''), unit: 'pack' };
  }
  return { text: formatQty(milli).replace(/,/g, ''), unit: 'base' };
}

type UnitInfo = Pick<Material, 'inventoryUnit' | 'purchaseUnit' | 'purchaseFactorMilli' | 'decimals'>;

export const hasPack = (m: UnitInfo) => m.purchaseUnit !== m.inventoryUnit && m.purchaseFactorMilli !== 1000;

/** 录入值 → 库存单位 milli；返回 error 说明为什么不能用 */
export function resolveQty(entry: QtyEntry, m: UnitInfo): { milli: number | null; entered: number | null; error: string | null } {
  if (!entry.text.trim()) return { milli: null, entered: null, error: null };
  if (entry.unit === 'pack' && hasPack(m)) {
    const packs = parseQty(entry.text, 3);
    if (packs === null) return { milli: null, entered: null, error: '数量格式不正确' };
    const base = toBaseQty(packs, m.purchaseFactorMilli);
    if (base === null || base % 10 ** (3 - m.decimals) !== 0) {
      return { milli: null, entered: null, error: `换算后不是整${m.inventoryUnit}，请改按${m.inventoryUnit}录入` };
    }
    return { milli: base, entered: packs, error: null };
  }
  const milli = parseQty(entry.text, m.decimals);
  if (milli === null) {
    return { milli: null, entered: null, error: m.decimals === 0 ? `请填写整数${m.inventoryUnit}` : `最多 ${m.decimals} 位小数` };
  }
  return { milli, entered: milli, error: null };
}

export function QtyInput({
  value,
  onChange,
  material,
  label,
  invalid,
  inputRef,
  allowPack = true,
  className,
  autoFocus,
  placeholder,
  dense,
}: {
  value: QtyEntry;
  onChange: (v: QtyEntry) => void;
  material: UnitInfo;
  label: string;
  invalid?: boolean;
  inputRef?: (el: HTMLInputElement | null) => void;
  allowPack?: boolean;
  className?: string;
  autoFocus?: boolean;
  placeholder?: string;
  /** 列表里用：下面那行提示没有内容时不占地方 */
  dense?: boolean;
}) {
  const pack = allowPack && hasPack(material);
  const r = resolveQty(value, material);
  const unitLabel = value.unit === 'pack' && pack ? material.purchaseUnit : material.inventoryUnit;
  // 8.2.32 R9：切换单位时有数字的先问一句（换算 / 清空），不再静默把「20 包」变成「20 箱」
  const [pending, setPending] = useState<{ to: QtyEntry['unit']; plan: Exclude<QtyUnitSwitch, { kind: 'plain' }> } | null>(null);
  // 换算以后框下写「已换算：20 包 = 1 箱」，数字或单位再变就不写了
  const [done, setDone] = useState<{ entry: QtyEntry; text: string } | null>(null);
  const doneText = done && done.entry.text === value.text && done.entry.unit === value.unit ? done.text : null;
  const switchUnit = (u: QtyEntry['unit']) => {
    if (value.unit === u) return setPending(null);
    const plan = planQtyUnitSwitch(value.text, value.unit, u, material);
    if (plan.kind === 'plain') {
      setPending(null);
      onChange({ ...value, unit: u });
    } else setPending({ to: u, plan });
  };
  const confirmSwitch = (how: 'convert' | 'clear' | 'cancel') => {
    if (!pending) return;
    if (how === 'convert' && pending.plan.kind === 'convert') {
      const next = { text: pending.plan.text, unit: pending.to };
      setDone({ entry: next, text: pending.plan.done });
      onChange(next);
    } else if (how === 'clear') onChange({ text: '', unit: pending.to });
    setPending(null);
  };
  return (
    <div className={cn('min-w-0', className)}>
      <div
        className={cn(
          'flex h-10 items-stretch overflow-hidden rounded-md border bg-card transition-[border-color,box-shadow] focus-within:border-pine focus-within:shadow-[0_0_0_3px_rgb(36_73_58/0.12)]',
          invalid || r.error ? 'border-clay' : 'border-line-strong hover:border-ink-4',
        )}
      >
        <input
          ref={inputRef}
          value={value.text}
          onChange={(e) => {
            setPending(null);
            onChange({ ...value, text: e.target.value });
          }}
          inputMode="decimal"
          autoComplete="off"
          aria-label={`${label}（${unitLabel}）`}
          aria-invalid={invalid || !!r.error || undefined}
          autoFocus={!!autoFocus && autoFocusOn()}
          placeholder={placeholder}
          className="num w-full min-w-0 bg-transparent px-3 text-right text-[15px] font-bold outline-none placeholder:text-[12.5px] placeholder:font-normal placeholder:text-ink-3"
        />
        {pack ? (
          <div role="radiogroup" aria-label={`${label}单位`} className="flex shrink-0 items-center gap-0.5 border-l border-line bg-paper-2/70 p-0.5">
            {(['base', 'pack'] as const).map((u) => (
              <button
                key={u}
                type="button"
                role="radio"
                aria-checked={value.unit === u}
                onClick={() => switchUnit(u)}
                className={cn(
                  'h-full min-w-8 rounded-[6px] px-1.5 text-[12.5px] font-bold transition-colors',
                  value.unit === u ? 'bg-card text-ink shadow-[0_1px_2px_rgb(28_35_31/0.12)]' : 'text-ink-3 hover:text-ink',
                )}
              >
                {u === 'base' ? material.inventoryUnit : material.purchaseUnit}
              </button>
            ))}
          </div>
        ) : (
          <span className="flex shrink-0 items-center border-l border-line bg-paper-2/70 px-2.5 text-[12.5px] font-bold text-ink-2">{material.inventoryUnit}</span>
        )}
      </div>
      {pending ? (
        <div role="alertdialog" aria-label={`${label}换单位`} data-testid="qty-unit-convert" className="mt-1 rounded-md border border-yuzu-deep/30 bg-yuzu-tint px-2 py-1.5 text-[12px] text-ink-2">
          <p data-testid="qty-unit-convert-text">{pending.plan.prompt}</p>
          <div className="mt-1 flex justify-end gap-1.5">
            {pending.plan.kind === 'convert' ? (
              <button type="button" onClick={() => confirmSwitch('convert')} className="rounded-sm bg-pine px-2 py-0.5 font-bold text-paper" data-testid="qty-unit-convert-ok">
                换算
              </button>
            ) : (
              <button type="button" onClick={() => confirmSwitch('cancel')} className="rounded-sm border border-line-strong bg-card px-2 py-0.5 font-semibold" data-testid="qty-unit-convert-cancel">
                不换单位
              </button>
            )}
            <button type="button" onClick={() => confirmSwitch('clear')} className="rounded-sm border border-line-strong bg-card px-2 py-0.5 font-semibold" data-testid="qty-unit-convert-clear">
              清空
            </button>
          </div>
        </div>
      ) : (
        <p
          className={cn('mt-1 h-4 truncate text-right text-[12px]', dense && 'empty:hidden', r.error ? 'font-semibold text-clay' : doneText ? 'font-semibold text-pine' : 'text-ink-3')}
          data-testid={doneText ? 'qty-unit-converted' : undefined}
        >
          {r.error
            ? r.error
            : doneText
              ? doneText
              : r.milli !== null && value.unit === 'pack' && pack
                ? `= ${formatQty(r.milli)} ${material.inventoryUnit}`
                : r.milli !== null && pack
                  ? (() => {
                      const t = packText(r.milli, material.purchaseFactorMilli, material.purchaseUnit, material.inventoryUnit);
                      return t ? `= ${t}` : '';
                    })()
                  : ''}
        </p>
      )}
    </div>
  );
}

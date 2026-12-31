/**
 * 收银台那一个输入框（店主 2026-12-17，SY 第二批，docs/CASHIER_REVAMP.md 第 21.6 节）：不收款时在左下命令栏（敲牌号、命令、项目），
 * 收款时搬进右下结账区（这一笔的金额、交易号、付款码、问一句的回答），敲的字和按钮、核对清单在同一块，眼睛不用左右来回。
 * 框只有一个：同一个 inputRef、同一套按键（CashierDeskPage 的 onSearchKeyDown 与全页按键），换地方时重新画；
 * 原来的框带着焦点被拿掉时，结账区这边的框把焦点接过来。读卡器、扫码枪照旧（cashierDeskCard.ts 认的是按键，不是框在哪）。
 */
import { useLayoutEffect, type ChangeEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { Hash } from 'lucide-react';
import { cn } from '../../lib/utils';
import { autoFocusField } from '../../lib/keysMode';
import { Kbd } from '../../components/ui';
import type { Ask, PayMethod, PayStep } from './cashierDeskModel';

export type DeskField = {
  inputRef: RefObject<HTMLInputElement | null>;
  onChange: (e: ChangeEvent<HTMLInputElement>) => void;
  onKeyDown: (e: ReactKeyboardEvent<HTMLInputElement>) => void;
  /** 框里现在的字：问一句时是回答，收款时是这一笔，不收款时是牌号、命令或项目名 */
  value: string;
  ask: Ask | null;
  paying: boolean;
  payStep: PayStep | null;
  payRemain: number;
  payMethod: PayMethod;
};

type HintOf = Pick<DeskField, 'ask' | 'paying' | 'payStep' | 'payRemain' | 'payMethod'>;

/** 框里的灰字：问一句时照那一句；不收款是敲牌号；收款时照这一步要敲什么（结账区窄，写短） */
export function deskHint(f: HintOf): string {
  if (f.ask) return f.ask.placeholder ?? (f.ask.options?.length ? '按数字键选，或 ↑ ↓ 再回车' : '');
  if (!f.paying) return '敲牌号回车或滴卡打开 · 敲项目名加项目 · 敲 / 输命令';
  if (f.payStep) {
    if (f.payStep.kind === 'scan') return '扫客人的付款码';
    return f.payStep.method === 'wechat' || f.payStep.method === 'alipay' ? '照支付凭证输单号（4–32 位，必填）' : '照 POS 小票输参考号（4–32 位，必填）';
  }
  if (f.payRemain <= 0) return '已收齐，回车结清';
  const m = f.payMethod.id;
  if (m === 'cash') return '敲客人给的钱；直接回车 = 收刚好';
  if (m === 'hkd') return '敲客人给的港元';
  if (m === 'wechat' || m === 'alipay') return '到账了再回车；分开收敲这一笔的金额';
  return '直接回车收全部；分开收敲这一笔的金额';
}

/** 问的这一句要不要敲字（没有选项，或有选项也能敲编号、原因）：只按数字选的，结账区里不画框，敲了的字写在问的那一句里 */
export function askTakesText(a: Ask): boolean {
  return !a.options?.length || a.placeholder !== undefined;
}
/** 敲的原因够不够字（和其余几页同一条，deskKit.tsx） */
export { askTooShort } from './deskKit';

/** 收款时框前面写的那个词：这一下敲的是什么 */
export function deskFieldLabel(f: HintOf): string {
  if (f.ask) return '回答';
  if (f.payStep) return f.payStep.kind === 'scan' ? '付款码' : f.payStep.method === 'wechat' || f.payStep.method === 'alipay' ? '单号' : '参考号';
  return '金额';
}

/**
 * 那一个输入框。at = bar：左下命令栏（不抢焦点：焦点不在框里时 Tab 换手牌、空格勾选才管用）；
 * at = pay：右下结账区（画出来时焦点在 body 上，多半是原来的框带着焦点被拿掉了，接过来；iPad 不自动聚焦，同 autoFocusField）
 */
export function DeskInput({ field, at, className }: { field: DeskField; at: 'bar' | 'pay'; className?: string }) {
  const { inputRef } = field;
  useLayoutEffect(() => {
    if (at === 'pay' && (!document.activeElement || document.activeElement === document.body)) autoFocusField(inputRef.current);
  }, [at, inputRef]);
  const common = {
    ref: inputRef,
    value: field.value,
    onChange: field.onChange,
    onKeyDown: field.onKeyDown,
    placeholder: deskHint(field),
    inputMode: 'text' as const,
    autoComplete: 'off',
    'data-testid': 'cashier-search',
  };
  if (at === 'bar')
    return (
      <div className={cn('relative', className)}>
        <Hash className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-ink-3" />
        <input
          {...common}
          aria-label={field.ask ? field.ask.title : '牌号或命令'}
          className="num h-14 w-full rounded-[14px] border border-line-strong bg-card pr-4 pl-12 text-[20px] font-bold outline-none placeholder:text-[14px] placeholder:font-normal placeholder:text-ink-4 focus:border-pine"
        />
      </div>
    );
  const label = deskFieldLabel(field);
  return (
    <label className={cn('flex h-12 items-center gap-2.5 rounded-[12px] border border-line-strong bg-card px-3 focus-within:border-pine', className)} data-testid="pay-field">
      <span className="shrink-0 text-[13px] font-semibold text-ink-3">{label}</span>
      <input
        {...common}
        aria-label={field.ask ? field.ask.title : `这一笔的${label}`}
        className="num h-full min-w-0 flex-1 bg-transparent text-[20px] font-bold outline-none placeholder:text-[13px] placeholder:font-normal placeholder:text-ink-4"
      />
    </label>
  );
}

/** 收款时左下命令栏那一格（SY 第二批）：框搬到右边去了，这里淡下来写怎么回账单；点了同按 Esc */
export function PayingBarNote({ onLeave }: { onLeave: () => void }) {
  return (
    <button
      type="button"
      onClick={onLeave}
      className="flex h-14 w-full items-center gap-2 rounded-[14px] border border-dashed border-line-strong bg-paper-2 px-4 text-[14px] font-semibold text-ink-3 hover:text-ink-2"
      data-testid="cmd-paying"
    >
      正在收款 · <Kbd>Esc</Kbd> 退回账单 <span className="ml-auto text-[12.5px] font-normal">金额在右边结账区敲</span>
    </button>
  );
}

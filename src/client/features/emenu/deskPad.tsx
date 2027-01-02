// 选桌页弹窗里的数字键盘与输入格（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md 第 2 节）。
// 格子写 inputMode="none"：iPad 点了不弹系统键盘盖住半个屏幕，接着的键盘、读卡器照样能敲进来。
// 手牌、人数、密码都只在弹窗里，弹窗一关就没了。

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { EMENU_PIN_LENGTH } from '@shared/emenu';
import { Dialog } from '../../components/Overlay';
import { Button } from '../../components/ui';
import { autoFocusField, typesText } from '../../lib/keysMode';
import { composing } from '../../lib/keymap';
import { cn } from '../../lib/utils';
import { pressPad, type PadKey } from './deskModel';

interface PadSlot {
  max: number;
  /** 只收数字（手牌号里有字母，不限） */
  digits?: boolean;
  /** 点进来以后第一个数字盖掉原来的（人数） */
  replace?: boolean;
  init?: string;
}
export const PIN_SLOT: PadSlot = { max: EMENU_PIN_LENGTH, digits: true };
export const GUESTS_SLOT: PadSlot = { max: 2, digits: true, replace: true };
export const TAG_SLOT: PadSlot = { max: 16 };
export const needPinText = `请输 ${EMENU_PIN_LENGTH} 位点单密码。`;

/** 一个弹窗里的几格共用一块键盘：现在按到哪一格、各格填了什么 */
export function usePad<K extends string>(slots: Record<K, PadSlot>, first: NoInfer<K>, onEdit: () => void) {
  const [values, setValues] = useState(() => Object.fromEntries(Object.entries<PadSlot>(slots).map(([k, s]) => [k, s.init ?? ''])) as Record<K, string>);
  const [active, setActive] = useState<K>(first);
  const [fresh, setFresh] = useState<K | null>(slots[first].replace ? first : null);
  const inputs = useRef<Partial<Record<K, HTMLInputElement | null>>>({});

  const set = (k: K, v: string) => setValues((s) => ({ ...s, [k]: v }));
  const choose = (k: K) => {
    setActive(k);
    setFresh(slots[k].replace ? k : null);
  };
  /** 换到这一格（上一格按了回车、这一格没填对） */
  const go = (k: K) => {
    choose(k);
    const el = inputs.current[k];
    autoFocusField(el);
    // iPad 不放光标：把原来那格的光标也拿开，接着敲的才会进这一格（下面的 keydown）
    if (document.activeElement !== el && typesText(document.activeElement)) (document.activeElement as HTMLElement).blur();
  };

  // 光标不在格子里就敲了数字、字母（读卡器、外接键盘）：先把光标放进现在这一格，这一下就进去了
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || typesText(document.activeElement)) return;
      if (e.key === 'Backspace' || /^[0-9a-z]$/i.test(e.key)) inputs.current[active]?.focus();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [active]);

  return {
    values,
    set,
    go,
    /** 快捷键填的人数：接着在键盘上按的第一个数字盖掉它 */
    quick: (k: K, v: string) => {
      set(k, v);
      if (active === k) setFresh(k);
      onEdit();
    },
    press: (key: PadKey) => {
      const replace = fresh === active;
      setValues((s) => ({ ...s, [active]: pressPad(s[active], key, slots[active].max, replace) }));
      setFresh(null);
      onEdit();
    },
    bind: (k: K) => ({
      inputRef: (el: HTMLInputElement | null) => {
        inputs.current[k] = el;
      },
      value: values[k],
      maxLength: slots[k].max,
      active: active === k,
      onFocus: (el: HTMLInputElement) => {
        choose(k);
        if (slots[k].replace) el.select();
      },
      onValue: (v: string) => {
        set(k, slots[k].digits ? v.replace(/\D/g, '') : v);
        setFresh(null);
        onEdit();
      },
    }),
  };
}

type Bound = ReturnType<ReturnType<typeof usePad>['bind']>;

/** 一格：标签、输入框、出错写在下面 */
export function PadInput({
  bound,
  label,
  placeholder,
  secret,
  error,
  errorTestId,
  onEnter,
  testId,
  autoFocus,
}: {
  bound: Bound;
  label: string;
  placeholder?: string;
  /** 点单密码：不显示输的是什么 */
  secret?: boolean;
  error?: string | null;
  errorTestId?: string;
  onEnter: () => void;
  testId: string;
  autoFocus?: boolean;
}) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-[14px] font-semibold text-ink-2">
        {label}
      </label>
      <input
        id={id}
        ref={bound.inputRef}
        type={secret ? 'password' : 'text'}
        inputMode="none"
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        data-autofocus={autoFocus ? '' : undefined}
        className={cn(
          'num h-12 w-full rounded-md border bg-card px-3.5 text-[20px] text-ink placeholder:text-[16px]',
          error ? 'border-clay' : bound.active ? 'border-pine ring-2 ring-pine/25' : 'border-line-strong',
          secret && 'tracking-[0.35em]',
        )}
        maxLength={bound.maxLength}
        value={bound.value}
        placeholder={placeholder}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onFocus={(e) => bound.onFocus(e.currentTarget)}
        onChange={(e) => bound.onValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || composing(e)) return;
          e.preventDefault();
          onEnter();
        }}
        data-testid={testId}
      />
      {error && (
        <p id={`${id}-error`} className="text-[14px] text-clay" role="alert" data-testid={errorTestId}>
          {error}
        </p>
      )}
    </div>
  );
}

/** 点单密码那一格：清台、改人数、换手牌、员工密码直进每次都要输（MX17），发一次就清掉 */
export const PinInput = ({ bound, error, onEnter, autoFocus }: { bound: Bound; error: string | null; onEnter: () => void; autoFocus?: boolean }) => (
  <PadInput
    bound={bound}
    label="员工点单密码"
    placeholder={`${EMENU_PIN_LENGTH} 位数字`}
    secret
    error={error}
    errorTestId="emenu-desk-pin-error"
    onEnter={onEnter}
    testId="emenu-desk-pin"
    autoFocus={autoFocus}
  />
);

const QUICK_GUESTS = [1, 2, 3, 4, 5, 6, 7, 8];

/** 人数：1–8 点一下，更多的点输入框用键盘 */
export function GuestsInput({ onQuick, quickTestId, ...input }: Omit<Parameters<typeof PadInput>[0], 'label' | 'placeholder' | 'secret'> & { onQuick: (v: string) => void; quickTestId: string }) {
  return (
    <div className="space-y-2">
      <PadInput {...input} label="人数" placeholder="几位" />
      <div className="grid grid-cols-4 gap-2" role="group" aria-label="人数快捷键">
        {QUICK_GUESTS.map((n) => {
          const on = input.bound.value === String(n);
          return (
            <button
              key={n}
              type="button"
              aria-pressed={on}
              className={cn('num h-11 rounded-md border text-[17px] font-semibold', on ? 'border-pine bg-pine text-paper' : 'border-line-strong bg-card text-ink active:bg-paper-2')}
              onMouseDown={keepFocus}
              onClick={() => onQuick(String(n))}
              data-testid={`${quickTestId}-${n}`}
            >
              {n}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** 按键盘上的键不把光标从格子里拿走：接着还能用外接键盘敲 */
const keepFocus = (e: { preventDefault: () => void }) => e.preventDefault();

const KEYS: { key: PadKey; label: string }[] = [
  ...(['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const).map((key) => ({ key, label: key })),
  { key: 'clear', label: '清空' },
  { key: '0', label: '0' },
  { key: 'back', label: '退格' },
];

/** 左边填、右边按键盘的弹窗：11 寸 iPad 横竖屏都放得下，不用滚 */
export function PadDialog({
  title,
  description,
  press,
  onClose,
  footer,
  testId,
  children,
}: {
  title: string;
  description?: string;
  press: (key: PadKey) => void;
  onClose: () => void;
  footer: ReactNode;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <Dialog open onClose={onClose} title={title} description={description} width="max-w-2xl" footer={footer}>
      <div className="grid gap-x-6 gap-y-4 sm:grid-cols-[minmax(0,1fr)_16rem]" data-testid={testId}>
        <div className="min-w-0 space-y-4">{children}</div>
        <div className="grid grid-cols-3 content-start gap-2" role="group" aria-label="数字键盘">
          {KEYS.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              className={cn('num h-14 rounded-md border border-line-strong bg-paper text-ink active:bg-paper-3', label.length > 1 ? 'text-[15px]' : 'text-[22px] font-semibold')}
              onMouseDown={keepFocus}
              onClick={() => press(key)}
              data-testid={`emenu-desk-key-${key}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </Dialog>
  );
}

/** 弹窗底部那一个要做的 */
export const PadSubmit = ({ busy, onClick, testId, children }: { busy: boolean; onClick: () => void; testId: string; children: ReactNode }) => (
  <Button variant="primary" size="lg" className="w-full" loading={busy} onClick={onClick} data-testid={testId}>
    {children}
  </Button>
);

/** 数字对上几张在店手牌：点一张 */
export function TagCandidates({ codes, busy, onPick, testId }: { codes: string[]; busy: boolean; onPick: (code: string) => void; testId: string }) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="点一张手牌">
      {codes.map((c) => (
        <Button key={c} size="lg" className="num" disabled={busy} onClick={() => onPick(c)} data-testid={`${testId}-${c}`}>
          {c}
        </Button>
      ))}
    </div>
  );
}
export const candidatesText = (codes: string[]) => `有 ${codes.length} 张在店的手牌是这个数字，点一张。`;

/** 弹窗还开着没有：关掉以后才回来的回话不再动页面 */
export function useAlive() {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return alive;
}

/** 多久没人碰（店主 2027-01-02 MX17：一分钟没人动清掉填了一半的，不锁屏） */
export function useIdle(ms: number, onIdle: () => void) {
  const live = useRef(onIdle);
  live.current = onIdle;
  useEffect(() => {
    let at = performance.now();
    const touch = () => {
      at = performance.now();
    };
    window.addEventListener('pointerdown', touch, true);
    window.addEventListener('keydown', touch, true);
    const t = window.setInterval(() => {
      if (performance.now() - at < ms) return;
      touch();
      live.current();
    }, 1_000);
    return () => {
      window.removeEventListener('pointerdown', touch, true);
      window.removeEventListener('keydown', touch, true);
      window.clearInterval(t);
    };
  }, [ms]);
}

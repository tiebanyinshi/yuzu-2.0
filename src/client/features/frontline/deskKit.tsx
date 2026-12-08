/**
 * 一线工作台共用的小部件（一线前端调整 · 样板）：「就地问一句」。
 * 照 demo 的做法：流程里缺什么就在命令栏上面出一块问一句——选一项（数字键 / ↑↓ + 回车）或敲一句，回车确定，Esc 取消，不弹窗。
 * 发卡台先用；收银台里那一份等这一页稳定后换成这里的。
 */
import { useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { cn } from '../../lib/utils';
import { Kbd } from '../../components/ui';

export type AskOpt = { label: string; sub?: string; value: string };
export type Ask = {
  title: string;
  prompt: string;
  options?: AskOpt[];
  confirmDigit?: boolean;
  placeholder?: string;
  /** 什么都没敲就回车时用的值 */ fallback?: string;
  /** 一问出来输入框里先填好的字（全选着，直接回车就用它，敲字就换掉；CRM 房态 P01 需求 5：自动排房把推荐的房号填进输入框） */
  initial?: string;
  /**
   * off = 这一句可能要扫别的码（会员码），页面认刷卡（deskCard.ts）这时不收，扫码盒打的字照常进框（同收银台 cashierDeskModel 的 Ask.swipe）；
   * 不写照页面平时的规矩
   */
  swipe?: 'off';
  resolve: (v: string | null) => void;
};

export function useAsk(inputRef: RefObject<HTMLInputElement | null>) {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [cur, setCur] = useState(0);
  const [text, setText] = useState('');
  const live = useRef<Ask | null>(null);
  live.current = ask;
  /** 先填好的字（Ask.initial）还没动过：焦点不在输入框时敲的第一个字换掉它，不接在后面 */
  const fresh = useRef(false);
  // 先填好的字：输入框本来就有焦点（刚在里面敲过字）时，画出来马上全选，不等下面的定时器——不然紧接着敲的字接在后面
  useLayoutEffect(() => {
    if (ask?.initial && fresh.current && document.activeElement === inputRef.current) inputRef.current?.select();
  }, [ask, inputRef]);
  /** 弹出后稍等一下再聚焦输入框的定时器：问答先一步关掉（刚弹出就按 Esc）就取消，不把焦点留在输入框里 */
  const focusTimer = useRef(0);

  const askFor = (a: Omit<Ask, 'resolve'>) =>
    new Promise<string | null>((resolve) => {
      setCur(0);
      setText(a.initial ?? '');
      fresh.current = !!a.initial;
      setAsk({ ...a, resolve });
      window.clearTimeout(focusTimer.current);
      focusTimer.current = window.setTimeout(() => {
        inputRef.current?.focus();
        // 已经敲了字（读卡器、手快的人在聚焦之前敲的）就不再全选，免得下一个字把敲了的换掉
        if (a.initial && fresh.current) inputRef.current?.select();
      }, 30);
    });
  const done = (value: string | null) => {
    const a = live.current;
    window.clearTimeout(focusTimer.current);
    setAsk(null);
    setText('');
    a?.resolve(value);
  };
  /** 回车：敲了字就用敲的；没敲就用选中的那一项；都没有就用 fallback */
  const enter = () => {
    const a = live.current;
    if (!a) return;
    const t = text.trim();
    const shortcut = a.confirmDigit && /^[1-9]$/.test(t) ? a.options?.[Number(t) - 1] : undefined;
    if (t) return done(shortcut?.value ?? t);
    const o = a.options?.[cur];
    if (o) done(o.value);
    else if (a.fallback !== undefined) done(a.fallback);
  };
  const move = (delta: number) => {
    const n = live.current?.options?.length ?? 0;
    if (n) setCur((c) => (c + delta + n) % n);
  };
  /** 输入框里敲字：有选项时敲一个数字就是选那一项 */
  const onInput = (value: string) => {
    const a = live.current;
    if (!a) return;
    if (!a.confirmDigit && a.options?.length && /^[1-9]$/.test(value) && a.options[Number(value) - 1]) return done(a.options[Number(value) - 1]!.value);
    // 先填好的字还没动过、敲的字接在了它后面（光标在末尾）：当作换掉
    const typed = fresh.current && a.initial && value.length > a.initial.length && value.startsWith(a.initial) ? value.slice(a.initial.length) : value;
    fresh.current = false;
    setText(typed.slice(0, 200));
  };
  /** 把输入框放回原来的字（刷卡没读时页面放回去，deskCard.ts）：放回的是先填好的字时照样全选着，敲字就换掉 */
  const restore = (value: string) => {
    const a = live.current;
    if (!a) return;
    fresh.current = !!a.initial && value === a.initial;
    setText(value.slice(0, 200));
    if (fresh.current) window.setTimeout(() => document.activeElement === inputRef.current && fresh.current && inputRef.current?.select(), 0);
  };
  /** 输入框里的按键；处理了返回 true */
  const onInputKey = (e: ReactKeyboardEvent<HTMLInputElement>): boolean => {
    if (!live.current) return false;
    if (e.key === 'Enter') enter();
    else if (e.key === 'Escape') done(null);
    else if (e.key === 'ArrowDown') move(1);
    else if (e.key === 'ArrowUp') move(-1);
    else return true;
    e.preventDefault();
    e.stopPropagation();
    return true;
  };
  /** 焦点不在输入框时的全页按键；正在问的时候按键都归它，返回 true */
  const onWindowKey = (e: KeyboardEvent): boolean => {
    const a = live.current;
    if (!a) return false;
    if (e.target === inputRef.current) return true;
    if (e.key === 'Escape') done(null);
    else if (e.key === 'Enter') enter();
    else if (e.key === 'ArrowDown') move(1);
    else if (e.key === 'ArrowUp') move(-1);
    else if (!a.confirmDigit && /^[1-9]$/.test(e.key) && a.options?.[Number(e.key) - 1]) done(a.options[Number(e.key) - 1]!.value);
    else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      inputRef.current?.focus();
      const first = fresh.current;
      fresh.current = false;
      setText((t) => (first ? e.key : t + e.key).slice(0, 200));
    } else return true;
    e.preventDefault();
    return true;
  };
  return { ask, cur, text, askFor, done, enter, onInput, restore, onInputKey, onWindowKey };
}

/** 问一句的那一块：标题、一句说明、带序号的选项 */
export function AskPanel({ kit, className }: { kit: ReturnType<typeof useAsk>; className?: string }) {
  const { ask, cur, text, done } = kit;
  if (!ask) return null;
  return (
    <div className={cn('rounded-[14px] border border-pine bg-card px-3.5 py-3 shadow-lift', className)} role="group" aria-label={ask.title} data-testid="ask-panel">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-[14px] font-bold">{ask.title}</span>
        <span className="whitespace-pre-line text-[13px] text-ink-2">{ask.prompt}</span>
        <span className="ml-auto text-[12px] text-ink-3">
          {ask.options?.length ? (
            <>
              <Kbd>↑</Kbd> <Kbd>↓</Kbd> 或数字键选 ·{' '}
            </>
          ) : null}
          <Kbd>Enter</Kbd> 确定 · <Kbd>Esc</Kbd> 返回
        </span>
      </div>
      {!!ask.options?.length && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {ask.options.slice(0, 9).map((o, i) => (
            <button
              key={o.value}
              type="button"
              onClick={() => done(o.value)}
              className={cn('flex min-h-9 items-center gap-2 rounded-[10px] border px-3 py-1 text-left text-[13px]', i === cur && !text ? 'border-pine bg-pine-tint' : 'border-line bg-paper-2')}
            >
              <span className="num text-ink-3">{i + 1}</span>
              <span>
                <span className="block font-semibold">{o.label}</span>
                {o.sub && <span className="block text-[12px] text-ink-3">{o.sub}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

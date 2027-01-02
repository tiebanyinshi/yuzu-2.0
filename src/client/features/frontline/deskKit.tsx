/**
 * 一线工作台共用的小部件（一线前端调整 · 样板）：「就地问一句」。
 * 照 demo 的做法：流程里缺什么就在命令栏上面出一块问一句——选一项（数字键 / ↑↓ + 回车）或敲一句，回车确定，Esc 取消，不弹窗。
 * 发卡台先用；收银台里那一份等这一页稳定后换成这里的。
 */
import { useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject, type SetStateAction } from 'react';
import { cn } from '../../lib/utils';
import { Kbd } from '../../components/ui';
import { autoFocusOn, noKeys } from '../../lib/keysMode';
import { useOptionalSession } from '../../lib/session';
import { DOUBLE_PRESS_MS, useHeldKeys } from './deskHeldKeys';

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
  /** 问的是原因、情况：敲的字不够 2 个时留在这一问、写这一句，补上再回车；不把整句关掉从头来（试营业前排查，2026-12-31） */
  tooShort?: string;
  /**
   * 空着回车就会做掉一件收不回来的事（下牌、开在用的柜、结束计时）：问句刚出来 300 毫秒内的回车是上一下连按的，不算看过以后答的，
   * 留在这一问等他再按（内测复盘，2027-01-01；同 finishAsk.ts 的 JB8）。按住不放的重复不用写这个，deskHeldKeys.ts 一律拦掉
   */
  settle?: boolean;
  resolve: (v: string | null) => void;
};

/** 回车时敲的字够不够：不够的写哪一句（问句没要求的、没敲字的为空） */
export const askTooShort = (a: Pick<Ask, 'tooShort'>, typed: string): string => (a.tooShort && typed.trim() && typed.trim().length < 2 ? a.tooShort : '');

/** 这一下空回车要不要当连按丢掉：敲了字的、不要紧的问句照收 */
export const tooSoon = (a: Pick<Ask, 'settle'>, typed: string, shownFor: number): boolean => !!a.settle && !typed.trim() && shownFor < DOUBLE_PRESS_MS;

export function useAsk(inputRef: RefObject<HTMLInputElement | null>) {
  useHeldKeys();
  /** 谁在用这一页：几页共用的提示照他的岗位写，不叫他去做做不到的事（dishOrderKit.ts 的 whichTarget） */
  const session = useOptionalSession();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [cur, setCur] = useState(0);
  const [text, setText] = useState('');
  /** 敲的字不够时写的那一句（Ask.tooShort）；接着敲就收起来 */
  const [hint, setHint] = useState('');
  const live = useRef<Ask | null>(null);
  live.current = ask;
  /** 这一问什么时候出来的 */
  const since = useRef(0);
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
      setHint('');
      setText(a.initial ?? '');
      fresh.current = !!a.initial;
      since.current = performance.now();
      setAsk({ ...a, resolve });
      window.clearTimeout(focusTimer.current);
      focusTimer.current = window.setTimeout(() => {
        // iPad（不用快捷键）：不把光标放进输入框，免得每问一句就弹出软键盘、盖住选项；有选项的点选项，要敲字时自己点输入框（店主 2026-12-15）。
        // 上一句是敲字答的、软键盘还开着：这一句只用点选的，收起键盘露出选项
        if (noKeys()) {
          if (a.options?.length && !a.placeholder && document.activeElement === inputRef.current) inputRef.current?.blur();
          return;
        }
        inputRef.current?.focus();
        // 已经敲了字（读卡器、手快的人在聚焦之前敲的）就不再全选，免得下一个字把敲了的换掉
        if (a.initial && fresh.current) inputRef.current?.select();
      }, 30);
    });
  const done = (value: string | null) => {
    const a = live.current;
    window.clearTimeout(focusTimer.current);
    setAsk(null);
    setHint('');
    setText('');
    a?.resolve(value);
    // iPad：一套问答做完（没有接着问下一句）就收起软键盘，不留着盖住半个屏幕（店主 2026-12-15）
    if (noKeys()) {
      focusTimer.current = window.setTimeout(() => {
        if (!live.current && document.activeElement === inputRef.current) inputRef.current?.blur();
      }, 30);
    }
  };
  /** 回车：敲了字就用敲的；没敲就用选中的那一项；都没有就用 fallback */
  const enter = () => {
    const a = live.current;
    if (!a || tooSoon(a, text, performance.now() - since.current)) return;
    const t = text.trim();
    const shortcut = a.confirmDigit && /^[1-9]$/.test(t) ? a.options?.[Number(t) - 1] : undefined;
    const short = shortcut ? '' : askTooShort(a, t);
    if (short) return setHint(short);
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
    setHint('');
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
    // 按住数字键不放：选完这一项，重复的那几下不接着替人答下一问
    else if (!(e.repeat && /^[1-9]$/.test(e.key) && live.current.options?.length)) return true;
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
      setHint('');
      setText((t) => (first ? e.key : t + e.key).slice(0, 200));
    } else return true;
    e.preventDefault();
    return true;
  };
  /** 人点了「键盘输入」（iPad）：这时才把光标放进输入框，弹出软键盘 */
  const typeIn = () => inputRef.current?.focus();
  return { session, ask, cur, text, hint, askFor, done, enter, onInput, restore, onInputKey, onWindowKey, typeIn };
}

/** 焦点不在输入框时敲的字接进输入框、退格删末一个：页面全页按键的最后一步，前面的键都没认才到这里。onType 是敲了字另外要做的（例如放掉选中的那一行） */
export function typeIntoInput(e: KeyboardEvent, inputRef: RefObject<HTMLInputElement | null>, setText: Dispatch<SetStateAction<string>>, max: number, onType?: () => void) {
  if (e.target === inputRef.current) return;
  if (e.key.length === 1) {
    e.preventDefault();
    inputRef.current?.focus();
    setText((t) => (t + e.key).slice(0, max));
    onType?.();
  } else if (e.key === 'Backspace') {
    e.preventDefault();
    setText((t) => t.slice(0, -1));
  }
}

/** 问句里的一个选项：序号、名字和一行小字（children 换成别的画法）；on 是回车会选的那一项 */
export function AskOption({ n, o, on, onPick, className, children }: { n: number; o: AskOpt; on: boolean; onPick: () => void; className?: string; children?: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onPick}
      className={cn('flex min-h-9 items-center gap-2 rounded-[10px] border px-3 py-1 text-left text-[13px]', on ? 'border-pine bg-pine-tint' : 'border-line bg-paper-2', className)}
    >
      <span className="num text-ink-3">{n}</span>
      {children ?? (
        <span>
          <span className="block font-semibold">{o.label}</span>
          {o.sub && <span className="block text-[12px] text-ink-3">{o.sub}</span>}
        </span>
      )}
    </button>
  );
}

/** 问一句的那一块：标题、一句说明、带序号的选项 */
export function AskPanel({ kit, className }: { kit: ReturnType<typeof useAsk>; className?: string }) {
  const { ask, cur, text, done } = kit;
  if (!ask) return null;
  const hasOpts = !!ask.options?.length;
  const canType = !hasOpts || !!ask.placeholder;
  const showConfirm = !hasOpts || (canType && text.trim().length > 0);
  const confirmLabel = !text.trim() && !hasOpts && ask.fallback !== undefined ? (ask.fallback === '' ? '不写，继续' : `用默认（${ask.fallback}）`) : '确定';
  const showTouch = noKeys() || (canType && text.trim().length > 0);
  return (
    <div className={cn('rounded-[14px] border border-pine bg-card px-3.5 py-3 shadow-lift', className)} role="group" aria-label={ask.title} data-testid="ask-panel">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-[14px] font-bold">{ask.title}</span>
        <span className="whitespace-pre-line text-[13px] text-ink-2">{ask.prompt}</span>
        <span className="ml-auto text-[12px] text-ink-3 nokeys:hidden">
          {hasOpts ? (
            <>
              <Kbd>↑</Kbd> <Kbd>↓</Kbd> 或数字键选 ·{' '}
            </>
          ) : null}
          <Kbd>Enter</Kbd> 确定 · <Kbd>Esc</Kbd> 返回
        </span>
        {/* 平板 / 触屏免回车按钮：iPad 常显；有输入内容时全端都给出「确定」按钮，手输选项（工号/小时数等）不再必须按回车 */}
        {showTouch && (
          <span className="ml-auto flex flex-wrap gap-1.5" data-testid="ask-touch">
            {noKeys() && canType && (
              <button
                type="button"
                onClick={kit.typeIn}
                className="tap relative h-10 touch-manipulation rounded-[10px] border border-line bg-paper-2 px-3.5 text-[13.5px] font-semibold text-ink-2"
                data-testid="ask-type"
              >
                键盘输入
              </button>
            )}
            {showConfirm && (
              <button type="button" onClick={kit.enter} className="tap relative h-10 touch-manipulation rounded-[10px] bg-pine px-4 text-[13.5px] font-semibold text-paper" data-testid="ask-confirm">
                {confirmLabel}
              </button>
            )}
            {noKeys() && (
              <button
                type="button"
                onClick={() => done(null)}
                className="tap relative h-10 touch-manipulation rounded-[10px] border border-line bg-paper-2 px-3.5 text-[13.5px] font-semibold text-ink-2"
                data-testid="ask-back"
              >
                返回
              </button>
            )}
          </span>
        )}
      </div>
      {kit.hint && (
        <p className="mt-1.5 text-[13px] font-semibold text-clay" role="alert" data-testid="ask-hint">
          {kit.hint}，接着敲就行
        </p>
      )}
      {!!ask.options?.length && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {ask.options.slice(0, 9).map((o, i) => (
            <AskOption key={o.value} n={i + 1} o={o} on={i === cur && !text} onPick={() => done(o.value)} className="tap relative touch-manipulation" />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * 页面底部那一行输入框（整页只有这一个）：左边小块写现在输的是什么；就地问一句开着时框里的字、按键归它（keys 是包了一层的问句，
 * 例如 deskDigitPick；不给就直接交给 useAsk），没在问时框里的字归页面。用例按 `<id>-input`、`<id>-input-label` 找它。
 */
export function DeskInput({
  id,
  kit,
  keys = kit,
  inputRef,
  label,
  labelClass = 'shrink-0',
  boxClass = 'h-14',
  text,
  onText,
  placeholder,
  name,
  active,
  onSubmit,
  children,
}: {
  id: string;
  kit: ReturnType<typeof useAsk>;
  keys?: { onInput: (value: string) => void; onInputKey: (e: ReactKeyboardEvent<HTMLInputElement>) => unknown };
  inputRef: RefObject<HTMLInputElement | null>;
  label: ReactNode;
  labelClass?: string;
  boxClass?: string;
  text: string;
  onText: (value: string) => void;
  placeholder: string;
  /** 没在问的时候这个框念作什么（aria-label） */
  name: string | undefined;
  /** 框外额外的激活高亮（例如房态正在安排这一单） */
  active?: boolean;
  /** 触屏免回车提交：有输入文字或 iPad 模式下在输入框右侧显示「确定」按钮 */
  onSubmit?: () => void;
  /** 框右边的一小句（正在提交、改完是多少……） */
  children?: ReactNode;
}) {
  const val = kit.ask ? kit.text : text;
  const canGo = !!kit.ask || val.trim().length > 0;
  return (
    <div className={cn('flex items-center gap-3 rounded-[14px] border bg-card px-4', boxClass, kit.ask || active ? 'border-pine' : 'border-line-strong focus-within:border-pine')}>
      <span className={cn('rounded-md bg-paper-3 px-2 py-1 text-[12.5px] font-bold text-ink-2', labelClass)} data-testid={`${id}-input-label`}>
        {label}
      </span>
      <input
        ref={inputRef}
        autoFocus={autoFocusOn()}
        value={val}
        onChange={(e) => (kit.ask ? keys.onInput(e.target.value) : onText(e.target.value))}
        onKeyDown={(e) => void keys.onInputKey(e)}
        placeholder={placeholder}
        aria-label={kit.ask ? kit.ask.title : name}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="go"
        className="h-full min-w-0 flex-1 bg-transparent text-[20px] font-bold outline-none placeholder:text-[14px] placeholder:font-normal placeholder:text-ink-4"
        data-testid={`${id}-input`}
      />
      {children}
      {onSubmit && (noKeys() || val.trim().length > 0) && (
        <button
          type="button"
          disabled={!canGo}
          onClick={onSubmit}
          className="tap relative h-9 shrink-0 touch-manipulation rounded-lg bg-pine px-3.5 text-[13.5px] font-semibold text-paper disabled:cursor-not-allowed disabled:bg-paper-3 disabled:text-ink-4"
          data-testid={`${id}-input-go`}
        >
          确定
        </button>
      )}
    </div>
  );
}

/** 按钮等于按那个键：接着由页面的全页按键处理 */
export const pressKey = (key: string) => window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

/**
 * 底部那排快捷键里的一个：键和名字，点了等于按那个键（给了 onClick 照给的做）；暂未开放的淡一点，后面写明。
 * tone 是字的颜色（没接上、这会儿按不了的更淡）；className 另加的样式（窄屏横着滚的 shrink-0、要外扩点按热区的 tap relative）
 */
export function KeyChip({
  k,
  tone = k.soon ? 'text-ink-3' : 'text-ink-2',
  className,
  ...rest
}: { k: { key: string; label?: string; name: ReactNode; soon?: boolean }; tone?: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      onClick={() => pressKey(k.key)}
      title={k.soon ? '暂未开放' : undefined}
      className={cn('flex h-8 items-center gap-1.5 rounded-full border border-line bg-card px-2.5 text-[12.5px] font-semibold hover:border-line-strong', tone, className)}
      {...rest}
    >
      <Kbd>{k.label ?? k.key}</Kbd> {k.name}
      {k.soon && <span className="text-[12px] font-normal text-ink-4">暂未开放</span>}
    </button>
  );
}

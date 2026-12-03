/**
 * 前端线第三波：桌台新版「就地问一句」里原因、预计恢复时间、桌台备注这几问（共用的 deskKit 不改，在这一页自己包一层）。
 * 共用的 useAsk 有选项时光标默认落在第 1 项、空着回车就选它，敲一个数字就选那一项；这几问照 demo 改成：
 *   - 原因（转台、撤台、维修、退菜、赠送、转挂账，需求方第 6、7 条 A 必填）：数字键直接选，空着回车不提交、提示一句，不默认选第 1 项；
 *   - 预计恢复时间（第 7 条 A 必填）：数字留在框里，回车时只敲了一个 1–n 才算快捷项，其余照敲的时间解析（人手敲「18:30」不会被「1」选走）；
 *   - 桌台备注（选填）：数字键直接选，空着回车跳过。
 * 三种都是先用 ↑↓ 动过，空着回车才选高亮的那一项。做法：选项不交给 useAsk（它就不会自己选），这里自己记、自己画。
 */
import { useRef, useState } from 'react';
import { cn } from '../../lib/utils';
import { Kbd } from '../../components/ui';
import { AskPanel, type AskOpt, type useAsk } from './deskKit';
import { strictEnter, type StrictMode } from './tableDeskModel';

type Kit = ReturnType<typeof useAsk>;
export interface StrictSpec {
  title: string;
  prompt: string;
  placeholder?: string;
  options: AskOpt[];
  mode: StrictMode;
  /** optional：空着回车用的值 */
  fallback?: string;
}
type Strict = { mode: StrictMode; options: AskOpt[]; fallback: string };

export function useStrictAsk(kit: Kit, hint: (text: string) => void) {
  const [strict, setStrict] = useState<Strict | null>(null);
  const [cur, setCur] = useState(-1);
  const seq = useRef(0);
  const live = strict && kit.ask ? strict : null;

  const askStrict = (a: StrictSpec) => {
    const id = ++seq.current;
    setStrict({ mode: a.mode, options: a.options, fallback: a.fallback ?? '' });
    setCur(-1);
    return kit.askFor({ title: a.title, prompt: a.prompt, placeholder: a.placeholder }).finally(() => {
      if (seq.current === id) setStrict(null);
    });
  };
  /** 敲一个数字就选上的那几项：预计恢复时间那一问、敲序号再回车的（confirmDigit，例如敲券码）没有（数字留在框里，回车才算） */
  const digitOptions = (): AskOpt[] | undefined => (live ? (live.mode === 'until' ? undefined : live.options) : kit.ask?.confirmDigit ? undefined : kit.ask?.options);
  /** 数字键选上（读卡器的头几个字等过 0.15 秒以后才到这里） */
  const pickDigit = (d: string) => {
    if (!live) return kit.onInput(d);
    const o = live.options[Number(d) - 1];
    if (o) kit.done(o.value);
  };
  /** 这几问的回车、↑↓：处理了返回 true */
  const onKey = (key: string): boolean => {
    if (!live) return false;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      const n = live.options.length;
      if (n) setCur((c) => (c < 0 ? (key === 'ArrowDown' ? 0 : n - 1) : (c + (key === 'ArrowDown' ? 1 : n - 1)) % n));
      return true;
    }
    if (key !== 'Enter') return false;
    const r = strictEnter(live.mode, kit.text, cur, live.options, live.fallback);
    if (r.kind === 'pick') kit.done(r.value);
    else if (r.kind === 'text') kit.enter();
    else hint(r.text);
    return true;
  };
  return { strict: live, cur, askStrict, digitOptions, pickDigit, onKey };
}

/** 问一句的那一块：这几问自己画（光标一开始不落在选项上），别的照共用的 AskPanel */
export function TableAskPanel({ kit, sa }: { kit: Kit; sa: ReturnType<typeof useStrictAsk> }) {
  const { ask, text, done } = kit;
  if (!ask) return null;
  if (!sa.strict) return <AskPanel kit={kit} />;
  const { options, mode } = sa.strict;
  return (
    <div className="rounded-[14px] border border-pine bg-card px-3.5 py-3 shadow-lift" role="group" aria-label={ask.title} data-testid="ask-panel" data-mode={mode}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-[14px] font-bold">{ask.title}</span>
        <span className="whitespace-pre-line text-[13px] text-ink-2">{ask.prompt}</span>
        <span className="ml-auto text-[12px] text-ink-3">
          {options.length ? (
            <>
              <Kbd>↑</Kbd> <Kbd>↓</Kbd> {mode === 'until' ? '或敲序号再回车' : '或数字键选'} ·{' '}
            </>
          ) : null}
          <Kbd>Enter</Kbd> 确定 · <Kbd>Esc</Kbd> 返回
        </span>
      </div>
      {!!options.length && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {options.slice(0, 9).map((o, i) => (
            <button
              key={o.value}
              type="button"
              onClick={() => done(o.value)}
              className={cn('flex min-h-9 items-center gap-2 rounded-[10px] border px-3 py-1 text-left text-[13px]', i === sa.cur && !text ? 'border-pine bg-pine-tint' : 'border-line bg-paper-2')}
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

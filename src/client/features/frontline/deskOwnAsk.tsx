/**
 * 「就地问一句」里选项由页面自己记、自己画的那几问（桌台 tableDeskAsk.tsx 的原因、预计恢复时间、桌台备注，柜况 lockerDeskAsk.tsx 的写原因）。
 * 共用的 useAsk 有选项时光标默认落在第 1 项、空着回车就选它，敲一个数字就选那一项；这几问不要这样，所以选项不交给它（它就不会自己选）：
 * 光标一开始不落在选项上，↑↓ 动过才有高亮的那一项；回车怎么算由各页给。
 */
import { useRef, useState, type ReactNode } from 'react';
import { Kbd } from '../../components/ui';
import { AskOption, type AskOpt, type useAsk } from './deskKit';

type Kit = ReturnType<typeof useAsk>;

export function useOwnAsk<S extends { options: readonly unknown[] }>(kit: Kit, enter: (spec: S, cur: number) => void) {
  const [spec, setSpec] = useState<S | null>(null);
  const [cur, setCur] = useState(-1);
  const seq = useRef(0);
  const live = spec && kit.ask ? spec : null;

  const askOwn = (s: S, a: Parameters<Kit['askFor']>[0]) => {
    const id = ++seq.current;
    setSpec(s);
    setCur(-1);
    return kit.askFor(a).finally(() => {
      if (seq.current === id) setSpec(null);
    });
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
    enter(live, cur);
    return true;
  };
  return { live, cur, askOwn, onKey };
}

/** 自己画的那一块；tip 是有选项时说明怎么选的一小句 */
export function OwnAskPanel({ kit, mode, tip, options, cur, option }: { kit: Kit; mode: string; tip: ReactNode; options: readonly AskOpt[]; cur: number; option?: (o: AskOpt) => ReactNode }) {
  const { ask, text, done } = kit;
  if (!ask) return null;
  return (
    <div className="rounded-[14px] border border-pine bg-card px-3.5 py-3 shadow-lift" role="group" aria-label={ask.title} data-testid="ask-panel" data-mode={mode}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-[14px] font-bold">{ask.title}</span>
        <span className="whitespace-pre-line text-[13px] text-ink-2">{ask.prompt}</span>
        <span className="ml-auto text-[12px] text-ink-3">
          {options.length ? <>{tip} · </> : null}
          <Kbd>Enter</Kbd> 确定 · <Kbd>Esc</Kbd> 返回
        </span>
      </div>
      {!!options.length && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {options.slice(0, 9).map((o, i) => (
            <AskOption key={o.value} n={i + 1} o={o} on={i === cur && !text} onPick={() => done(o.value)}>
              {option?.(o)}
            </AskOption>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * 柜况新版「就地问一句」里写原因的那几问（锁定、解锁、报修、修好了、暂停、恢复、开柜、写卡、清卡、释放手机柜；需求方第 5 条 B：都写原因）。
 * 共用的 useAsk 有选项时敲一个数字就选那一项；写原因照 demo（原型 wkKey）改成：框里只有 1 位数字再回车才算选常用原因，
 * 别的字都当原因（「12 点的客人说打不开」不会被 1 选走）；空着回车提示一句，不默认选第 1 项（先用 ↑↓ 动过的选高亮的那一项）。
 * 做法同桌台的 tableDeskAsk.tsx：选项不交给 useAsk（它就不会自己选），这里自己记、自己画；共用的 deskKit 不改。
 */
import { useRef, useState } from 'react';
import { cn } from '../../lib/utils';
import { Kbd } from '../../components/ui';
import { AskPanel, type useAsk } from './deskKit';
import { reasonEnter } from './lockerDeskModel';

type Kit = ReturnType<typeof useAsk>;
export interface ReasonSpec {
  title: string;
  /** 写在「写原因」前面的一句（例如「锁的原因：……」「柜里有客人」） */
  pre?: string;
  options: readonly string[];
}

export function useReasonAsk(kit: Kit, hint: (text: string) => void) {
  const [spec, setSpec] = useState<{ options: readonly string[] } | null>(null);
  const [cur, setCur] = useState(-1);
  const seq = useRef(0);
  const live = spec && kit.ask ? spec : null;

  /** 问原因：回车给原因（2–100 字），Esc 给 null */
  const askReason = (a: ReasonSpec) => {
    const id = ++seq.current;
    setSpec({ options: a.options });
    setCur(-1);
    const n = a.options.length;
    return kit
      .askFor({
        title: a.title,
        prompt: `${a.pre ? `${a.pre} ` : ''}写原因：${n ? `输数字（${n === 1 ? '1' : `1–${n}`}）回车选常用的，或` : ''}在下面输入框打字回车`,
        placeholder: n ? '输数字回车选常用的，或打字写原因（2–100 字）回车' : '写原因（2–100 字）回车',
      })
      .finally(() => {
        if (seq.current === id) setSpec(null);
      });
  };
  /** 写原因这一问的回车、↑↓：处理了返回 true */
  const onKey = (key: string): boolean => {
    if (!live) return false;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      const n = live.options.length;
      if (n) setCur((c) => (c < 0 ? (key === 'ArrowDown' ? 0 : n - 1) : (c + (key === 'ArrowDown' ? 1 : n - 1)) % n));
      return true;
    }
    if (key !== 'Enter') return false;
    const r = reasonEnter(kit.text, cur, live.options);
    if (r.kind === 'hint') hint(r.text);
    else kit.done(r.value);
    return true;
  };
  return { live, cur, askReason, onKey };
}

/** 问一句的那一块：写原因的自己画（光标一开始不落在选项上，数字要回车才算），别的照共用的 AskPanel */
export function LockerAskPanel({ kit, ra }: { kit: Kit; ra: ReturnType<typeof useReasonAsk> }) {
  const { ask, text, done } = kit;
  if (!ask) return null;
  if (!ra.live) return <AskPanel kit={kit} />;
  const options = ra.live.options;
  return (
    <div className="rounded-[14px] border border-pine bg-card px-3.5 py-3 shadow-lift" role="group" aria-label={ask.title} data-testid="ask-panel" data-mode="reason">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-[14px] font-bold">{ask.title}</span>
        <span className="whitespace-pre-line text-[13px] text-ink-2">{ask.prompt}</span>
        <span className="ml-auto text-[12px] text-ink-3">
          {options.length ? (
            <>
              输数字再 <Kbd>Enter</Kbd> 选 ·{' '}
            </>
          ) : null}
          <Kbd>Enter</Kbd> 确定 · <Kbd>Esc</Kbd> 返回
        </span>
      </div>
      {options.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {options.slice(0, 9).map((o, i) => (
            <button
              key={o}
              type="button"
              onClick={() => done(o)}
              className={cn('flex min-h-9 items-center gap-2 rounded-[10px] border px-3 py-1 text-left text-[13px]', i === ra.cur && !text ? 'border-pine bg-pine-tint' : 'border-line bg-paper-2')}
            >
              <span className="num text-ink-3">{i + 1}</span>
              <span className="font-semibold">{o}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

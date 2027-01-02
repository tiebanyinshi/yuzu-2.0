// 「就地问一句」里的数字键（各工作台共用）：有选项时按的单个数字先等 0.15 秒再选
// （roomDeskModel 的 createDigitHold）。键盘式读卡器打卡号时头几个字先进页面，卡号以 1–9 开头就会把选项按下去；等的这一下里又来了字
// 就不算（人接着敲的连成一串，读卡器打的回车时恢复），按了数字马上回车的立刻选中。大屏不认刷卡，读卡器照样会被人在那台电脑上滴一下，也用它。
import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import type { AskOpt, useAsk } from './deskKit';
import { createDigitHold } from './roomDeskModel';

type AskKit = ReturnType<typeof useAsk>;
/** 选项不交给 useAsk、页面自己记自己画的那几问（桌台 useStrictAsk、柜况 useReasonAsk） */
interface OwnAsk {
  /** 这几问的回车、↑↓：处理了返回 true */
  onKey: (key: string) => boolean;
  /** 敲一个数字就选上的那几项；不给就是 useAsk 的选项 */
  digitOptions?: () => AskOpt[] | undefined;
  /** 输入框里的数字等过了怎么选；不给就交给 useAsk */
  pickDigit?: (digit: string) => void;
}
const isDigit = (s: string) => /^[1-9]$/.test(s);

export function useDigitPick(kit: AskKit, inputRef: RefObject<HTMLInputElement | null>, own?: OwnAsk) {
  const hold = useRef(createDigitHold()).current;
  /** 先按下、还在等的那个数字 */
  const held = useRef<string | null>(null);
  const options = () => (own?.digitOptions ? own.digitOptions() : kit.ask?.options);
  const forget = () => {
    held.current = null;
    hold.cancel();
  };
  const wait = (digit: string, pick: () => void) => {
    held.current = digit;
    hold.defer(() => {
      held.current = null;
      pick();
    });
  };
  // 等的时候又来了一个字：那一下不算选。在 window 捕获阶段看：deskCard 从一串的第 4 个字起就拦下，页面自己的监听、输入框都收不到
  useEffect(() => {
    const cancelOnMore = (e: KeyboardEvent) => void (hold.pending() && e.key.length === 1 && hold.cancel());
    window.addEventListener('keydown', cancelOnMore, true);
    return () => window.removeEventListener('keydown', cancelOnMore, true);
  }, [hold]);
  // 问句换了、关了：还在等的作废
  useEffect(() => {
    held.current = null;
    hold.cancel();
  }, [kit.ask, hold]);

  return {
    /** 先压着的那个数字不选了 */
    forget,
    /** 交给 useDeskCardSwipe：读卡器打的字进了页面的输入框、问句，认出是刷卡以后都放回原来的；问句里的单个数字不放（放回去会当成选了那一项） */
    keepText: (text: string, setText: (v: string) => void) => ({
      snapshot: () => ({ text, askText: kit.text }),
      restore: (was: { text: string; askText: string }) => {
        forget();
        setText(was.text);
        if (kit.ask && kit.text !== was.askText && !isDigit(was.askText)) kit.onInput(was.askText);
      },
    }),
    /** 问句开着时输入框里的字：有选项时敲了单个数字先等一下，接着又敲了字就连起来当一串 */
    onInput(v: string) {
      const before = held.current;
      forget();
      const value = before === null || v === '' ? v : before + v;
      if (!kit.text && isDigit(value) && options()?.[Number(value) - 1]) wait(value, () => (own?.pickDigit ?? kit.onInput)(value));
      else kit.onInput(value);
    },
    /** 输入框里的按键（问句开着时交给 useAsk） */
    onInputKey(e: ReactKeyboardEvent<HTMLInputElement>) {
      // 按住数字键不放：重复的那几下不接着替人答下一问
      if (e.repeat && isDigit(e.key) && options()?.length) return e.preventDefault();
      if (e.key === 'Enter' && hold.pending()) {
        // 人敲了数字马上回车：就是选这一项
        e.preventDefault();
        e.stopPropagation();
        hold.flush();
        return;
      }
      if (e.key === 'Escape') forget();
      if (own?.onKey(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      void kit.onInputKey(e);
    },
    /** 光标不在输入框里时的全页按键；接手了返回 true。先压着一个数字时又来了字就连成一串进输入框，人按了回车先把那一下选了 */
    onWindowKey(e: KeyboardEvent, plain: boolean): boolean {
      if (!kit.ask || e.target === inputRef.current) return false;
      const before = held.current;
      if (before !== null) {
        if (plain && e.key.length === 1) {
          e.preventDefault();
          forget();
          inputRef.current?.focus();
          kit.onInput(before + e.key);
          return true;
        }
        if (e.key === 'Enter' && hold.pending()) {
          e.preventDefault();
          hold.flush();
          return true;
        }
        forget();
      }
      const opt = plain && isDigit(e.key) ? options()?.[Number(e.key) - 1] : undefined;
      if (opt) {
        e.preventDefault();
        wait(e.key, () => kit.done(opt.value));
        return true;
      }
      if (!own?.onKey(e.key)) return false;
      e.preventDefault();
      return true;
    },
  };
}

/** 数字键除了选项还有别的用处、全页按键自己排先后的页面（房态、发卡台）：等不等由页面给的 hold 管，这里只管问一句的输入框里那一段 */
export function useAskHold(kit: AskKit, hold: ReturnType<typeof createDigitHold>) {
  /** 输入框里先压着的那个数字 */
  const held = useRef<string | null>(null);
  const forget = () => {
    held.current = null;
    hold.cancel();
  };
  return {
    forget,
    /** 有选项时敲了单个数字先等一下；接着又敲了字就连起来当一串 */
    onInput(v: string) {
      const before = held.current;
      forget();
      const value = before === null || v === '' ? v : before + v;
      if (kit.ask?.confirmDigit || !isDigit(value) || !kit.ask?.options?.[Number(value) - 1]) return kit.onInput(value);
      held.current = value;
      hold.defer(() => {
        held.current = null;
        kit.onInput(value);
      });
    },
    onInputKey(e: ReactKeyboardEvent<HTMLInputElement>) {
      if (held.current !== null && e.key === 'Enter') {
        // 人敲了数字马上回车：就是选这一项
        e.preventDefault();
        e.stopPropagation();
        return hold.flush();
      }
      if (held.current !== null && e.key === 'Escape') forget();
      kit.onInputKey(e);
    },
  };
}

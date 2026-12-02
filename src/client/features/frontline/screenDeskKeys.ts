// 大屏新版（ScreenDeskPage）就地问一句里的数字键：有选项时按的单个数字先等一下再选（照休闲娱乐、后厨出品，房态的 createDigitHold，
// 0.15 秒）——这一页不认刷卡，但读卡器照样会被人在这台电脑上滴一下，卡号以 1–9 开头时头一个字不能把「重叫」「本机不再播报」按下去；
// 等的这一下里又来了字就不算（连成一串交给问句，回车时页面说「这一页不认刷卡」）；按了数字马上回车的立刻选中。
import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import type { useAsk } from './deskKit';
import { createDigitHold } from './roomDeskModel';

type AskKit = ReturnType<typeof useAsk>;
const isDigit = (s: string) => /^[1-9]$/.test(s);

export function useScreenDigitPick(kit: AskKit, inputRef: RefObject<HTMLInputElement | null>) {
  const hold = useRef(createDigitHold()).current;
  /** 先按下、还在等的那个数字 */
  const held = useRef<string | null>(null);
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
  // 等的时候又来了一个字（捕获阶段最先看到）：那一下不算选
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
    /** 问句开着时输入框里的字 */
    onInput(v: string) {
      const before = held.current;
      forget();
      const value = before === null || v === '' ? v : before + v;
      const options = kit.ask?.options ?? [];
      if (!kit.text && isDigit(value) && options[Number(value) - 1]) wait(value, () => kit.onInput(value));
      else kit.onInput(value);
    },
    /** 输入框里的按键（问句开着时交给 useAsk） */
    onInputKey(e: ReactKeyboardEvent<HTMLInputElement>) {
      if (e.key === 'Enter' && hold.pending()) {
        e.preventDefault();
        e.stopPropagation();
        hold.flush();
        return;
      }
      if (e.key === 'Escape') forget();
      void kit.onInputKey(e);
    },
    /** 光标不在输入框里时的全页按键；接手了返回 true */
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
      const opt = plain && isDigit(e.key) ? kit.ask.options?.[Number(e.key) - 1] : undefined;
      if (!opt) return false;
      e.preventDefault();
      wait(e.key, () => kit.done(opt.value));
      return true;
    },
  };
}

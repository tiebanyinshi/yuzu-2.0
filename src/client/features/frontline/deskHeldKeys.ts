// 工作台上按住不放的键：系统会自动重复发键，做事的键只认第一下（内测复盘，2027-01-01）。
// 就地问答空着回车取默认那一项：按住回车不到一秒，一路替人答完「几份、谁的原因、为什么」，菜一道接一道退掉、台位直接结束计时。
// F 键早就这么做了（deskKeys.ts），回车、Delete 和页面上的字母键原来各页各拦，漏了的就中招；这里在 window 捕获阶段一处拦掉，
// 页面按键、输入框里的回车、问句都收不到重复的那几下。↑ ↓、翻页、退格、打字按住照旧。
import { useEffect } from 'react';
import { isTypingTarget } from '../../lib/utils';

/** 问句刚出来就跟着的第二下是连按，不是看过以后答的（JB8） */
export const DOUBLE_PRESS_MS = 300;

/** 这一下是按住不放自动重复出来的，而且会做事：不算第二次按 */
export function heldAct(e: Pick<KeyboardEvent, 'key' | 'repeat' | 'target'>): boolean {
  if (!e.repeat) return false;
  // 多行的框里按住回车是在换行
  if (e.key === 'Enter') return (e.target as HTMLElement | null)?.tagName !== 'TEXTAREA';
  if (/^F([1-9]|1[0-2])$/.test(e.key)) return true;
  return !isTypingTarget(e.target) && (e.key === 'Delete' || e.key.length === 1);
}

const onKey = (e: KeyboardEvent) => {
  if (!heldAct(e)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
};
let desks = 0;

/** 工作台开着的时候拦（useAsk 里挂，每个工作台都有；同时开着几个只挂一次） */
export function useHeldKeys(): void {
  useEffect(() => {
    if (desks++ === 0) window.addEventListener('keydown', onKey, true);
    return () => {
      if (--desks === 0) window.removeEventListener('keydown', onKey, true);
    };
  }, []);
}

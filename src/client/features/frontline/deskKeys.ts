import { useEffect, type RefObject } from 'react';
import { isTypingTarget } from '../../lib/utils';
import type { useAsk } from './deskKit';

/**
 * 工作台的全页按键（弹窗开着时不接）：F 键交给 fkey；就地问一句开着时归问句；按着 Ctrl / ⌘ / Alt 的、在别的框里打字的不管；其余交给 key。
 * 每次渲染换上新的，读到的是这一次的选中、输入。房态、发卡台、大屏的先后不一样，各写各的
 */
export function useDeskKeys(
  kit: ReturnType<typeof useAsk>,
  inputRef: RefObject<HTMLInputElement | null>,
  on: {
    /** 问句里的数字键先等一下再选（deskDigitPick.ts） */
    digits?: { onWindowKey: (e: KeyboardEvent, plain: boolean) => boolean };
    /** F1–F12；问句开着时也到这里，由页面说先完成那一步 */
    fkey: (key: string) => unknown;
    /** 排在问句前面先看的键（plain：没按着 Ctrl / ⌘ / Alt）；接手了返回 true */
    first?: (e: KeyboardEvent, plain: boolean) => boolean;
    key: (e: KeyboardEvent) => unknown;
  },
) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      if (/^F([1-9]|1[0-2])$/.test(e.key)) {
        e.preventDefault();
        // 按住不放的自动重复不算第二次按（试营业前排查，2026-12-31）：按住 F5 会把几张单一路推到「做好了」
        if (!e.repeat) on.fkey(e.key);
        return;
      }
      const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
      if (on.digits?.onWindowKey(e, plain) || on.first?.(e, plain) || kit.onWindowKey(e)) return;
      if (!plain || (isTypingTarget(e.target) && e.target !== inputRef.current)) return;
      on.key(e);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
}

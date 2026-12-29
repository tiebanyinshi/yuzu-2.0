// StoreRail 提前加载此模块，在 GlobalHotkeys 之前处理当前页面的快捷键。
// 例如收款时按 Alt + 数字应交给收银台，不能跳到其他页面。
import { useEffect, useRef } from 'react';
import { altCode, openDialog } from '../../lib/keymap';

/** 页面交进来的判断：返回 true = 页面接手了（不跳页） */
type AltHandler = (k: string) => boolean;
const handlers: AltHandler[] = [];

function onKey(e: KeyboardEvent) {
  const handle = handlers.at(-1);
  if (!handle) return;
  const k = altCode(e);
  if (k === null || openDialog()) return;
  if (!handle(k)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}
if (typeof window !== 'undefined') window.addEventListener('keydown', onKey, true);

/** 页面挂着时，⌥ 键先问它（handle 每次画都取最新的，不用 useCallback） */
export function useFrontlineAltKeys(handle: AltHandler) {
  const latest = useRef(handle);
  latest.current = handle;
  useEffect(() => {
    const h: AltHandler = (k) => latest.current(k);
    handlers.push(h);
    return () => {
      const i = handlers.indexOf(h);
      if (i >= 0) handlers.splice(i, 1);
    };
  }, []);
}

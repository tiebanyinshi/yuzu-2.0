/**
 * 新版页面在全局快捷键（src/client/lib/keymap.tsx 的 GlobalHotkeys：⌥1–⌥9 跳导航第几个入口、⌥0 全部功能、⌥N 通知）之前先看一眼 ⌥ 键
 * （需求方 2026-12-01「修」：收银台收款收到一半按 ⌥数字，页面被切走）。keymap.tsx 不改。
 *
 * 为什么在模块加载时挂：GlobalHotkeys 挂在 window 的捕获阶段，在门店外壳 AppShell 里，effect 一跑就挂上；
 * 同一处（window、捕获阶段）的监听按挂上的先后跑，页面是按需加载的，自己在 effect 里挂的总排在它后面，拦不住。
 * 所以这里在模块加载时挂一个、一直不摘：侧栏的 FrontlineNav（AppShell → StoreRail 直接引用，不是按需加载的）引用这个模块，
 * 门店页面画出来之前它就挂好了，排在 GlobalHotkeys 前面；GlobalHotkeys 以后重挂也只会排得更后。
 * 页面用 useFrontlineAltKeys 把自己的判断交进来；没有页面交判断、或者页面说不管，按键照旧交给 GlobalHotkeys。
 *
 * 判断照 keymap.tsx：按 e.code 认键（苹果电脑按住 Option 打出来的是特殊符号）、组字中不管、有对话框开着时不管（对话框自己处理 ⌥数字）。
 * 页面接手的按键 stopImmediatePropagation：同在 window 捕获阶段的 GlobalHotkeys、认刷卡（deskCard.ts）、useAskPick 都收不到这一下。
 * 认刷卡遇到 ⌥ 键本来就只是清空、不读；useAskPick 等着选的那一下由页面在接手时自己作废。
 */
import { useEffect, useRef } from 'react';
import { composing, openDialog } from '../../lib/keymap';

/** ⌥ / Alt + 数字（'0'–'9'）、字母 N（'N'）；别的键 null。同 keymap.tsx 的 altCode */
function altKeyOf(e: KeyboardEvent): string | null {
  if (!e.altKey || e.ctrlKey || e.metaKey || composing(e)) return null;
  if (/^Digit[0-9]$/.test(e.code)) return e.code.slice(5);
  if (/^Numpad[0-9]$/.test(e.code)) return e.code.slice(6);
  if (e.code === 'KeyN') return 'N';
  return null;
}

/** 页面交进来的判断：返回 true = 页面接手了（不跳页） */
type AltHandler = (k: string) => boolean;
const handlers: AltHandler[] = [];

function onKey(e: KeyboardEvent) {
  const handle = handlers.at(-1);
  if (!handle) return;
  const k = altKeyOf(e);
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

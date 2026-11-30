// 终端机自带的扫码窗口（扫码头，例如商米的安卓终端；店主 2026-11-30，docs/CANTEEN.md 第 22 节）：不开相机，员工把饭卡码对着扫码窗口就登记。
// 扫码头把读到的内容当成键盘输入送进来，终端的「设置 → 扫码头」里有两种送法：
//   · 模拟按键：一个字一个字按下去，最后多半带一个回车——焦点不在输入框里时，页面也收得到这些按键（feedKey）；
//   · 填充到输入框：整串直接填进正拿着焦点的输入框——所以扫码页放一个看不见的输入框拿着焦点（inputmode=none，不弹手机键盘）。
// 看不见的输入框只在安卓上拿焦点（商米终端是安卓；iPhone 上拿着焦点会冒出键盘上面那一条），
// 别的输入框（手动登记搜名字、撤销原因）在用的时候不抢；点了按钮、关了面板以后再拿回来。
// 认出完整的饭卡码就交（不等回车：饭卡码最后的签名固定 8 位，凑齐了就是完整的）；回车时不是饭卡码的报「这不是饭卡码」。
// 纯函数部分 tests/canteen-scanner-head.test.ts 核对；页面上的走法 e2e-canteen/canteen.spec.ts「负责人：终端机的扫码窗口」。

import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { parseCanteenCode } from '@shared/canteen';

/** 一段文字是不是完整的饭卡码（首尾空白、大小写都不管）；是的话给规整好的（大写），不是为空 */
export function mealCodeIn(text: string): string | null {
  const t = text.trim().toUpperCase();
  return parseCanteenCode(t) ? t : null;
}

/** 扫码头「模拟按键」送来的字：两个键隔得超过这么久（人手敲的、上一次没扫完的）就从头算 */
export const KEY_GAP_MS = 120;
/** 攒的字超过这么长还不是饭卡码就丢掉（饭卡码最长 30 个字左右） */
const MAX_BUFFER = 120;
/** 回车时攒的字不到这么长的不当成扫到了东西（偶尔按到的键） */
const MIN_JUNK = 4;

export interface KeyBuffer {
  text: string;
  lastAt: number;
}
export const emptyKeyBuffer = (): KeyBuffer => ({ text: '', lastAt: 0 });

/**
 * 焦点不在输入框里时按下的一个键（KeyboardEvent.key）：攒成一串，凑出完整的饭卡码就给 code；
 * 回车、Tab 时攒的不是饭卡码（又够长）就给 junk（扫到了别的码）；Shift 之类的功能键不算字、也不打断
 */
export function feedKey(buf: KeyBuffer, key: string, at: number): { buf: KeyBuffer; code: string | null; junk: string | null } {
  if (key === 'Enter' || key === 'Tab') {
    const text = at - buf.lastAt > KEY_GAP_MS ? '' : buf.text;
    const code = mealCodeIn(text);
    return { buf: emptyKeyBuffer(), code, junk: !code && text.trim().length >= MIN_JUNK ? text.trim() : null };
  }
  if (key.length !== 1) return { buf, code: null, junk: null };
  const text = (at - buf.lastAt > KEY_GAP_MS ? '' : buf.text) + key;
  const code = mealCodeIn(text);
  if (code) return { buf: emptyKeyBuffer(), code, junk: null };
  return { buf: text.length > MAX_BUFFER ? emptyKeyBuffer() : { text, lastAt: at }, code: null, junk: null };
}

const SEEN_KEY = 'yuzu.canteen.scanHead.v1';
/** 填进看不见的输入框以后，这么久没凑成饭卡码就当成扫到了别的码（「填充」一次就是整串，「模拟按键」一串也在这以内按完） */
const FILL_IDLE_MS = 600;

const isEditable = (el: Element | null) =>
  !!el && (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && el.type !== 'file') || (el as HTMLElement).isContentEditable);

function readSeen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * 扫码页用：收扫码头送来的饭卡码。input 绑在看不见的输入框上（capture 为假时不渲染它）；
 * seen：这台机器扫码头送来过饭卡码（记在这台机器上，之后页面上写扫码窗口的状态）；ready：看不见的输入框正拿着焦点
 */
export function useScannerHead(onCode: (code: string) => void, onJunk: (text: string) => void) {
  const [capture] = useState(() => /Android/i.test(navigator.userAgent));
  const [seen, setSeen] = useState(readSeen);
  const [ready, setReady] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const handlers = useRef({ onCode, onJunk });
  handlers.current = { onCode, onJunk };
  const idle = useRef<number | undefined>(undefined);

  const got = useCallback((code: string) => {
    if (!readSeen()) {
      try {
        localStorage.setItem(SEEN_KEY, '1');
      } catch {
        // 存不下只是下次不写扫码窗口的状态，照样登记
      }
    }
    setSeen(true);
    handlers.current.onCode(code);
  }, []);

  /** 没有别的输入框在用时，让看不见的输入框拿回焦点 */
  const grab = useCallback(() => {
    const el = input.current;
    if (!el || document.visibilityState !== 'visible') return;
    const active = document.activeElement;
    if (active === el || (active && active !== document.body && isEditable(active))) return;
    el.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!capture) return;
    const later = () => window.setTimeout(grab, 0);
    grab();
    document.addEventListener('focusout', later);
    document.addEventListener('pointerup', later);
    document.addEventListener('visibilitychange', later);
    return () => {
      document.removeEventListener('focusout', later);
      document.removeEventListener('pointerup', later);
      document.removeEventListener('visibilitychange', later);
      window.clearTimeout(idle.current);
    };
  }, [capture, grab]);

  // 焦点不在输入框里时：「模拟按键」的字一个个按进来
  useEffect(() => {
    let buf = emptyKeyBuffer();
    const onKey = (e: KeyboardEvent) => {
      if (e.target === input.current || isEditable(e.target instanceof Element ? e.target : null) || e.ctrlKey || e.metaKey || e.altKey) return;
      const r = feedKey(buf, e.key, performance.now());
      buf = r.buf;
      if (r.code) {
        e.preventDefault();
        got(r.code);
      } else if (r.junk) {
        handlers.current.onJunk(r.junk);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [got]);

  /** 看不见的输入框里现在的字：是饭卡码就交并清空；扫到别的码的报一下并清空 */
  const settle = (final: boolean) => {
    const el = input.current;
    if (!el) return;
    window.clearTimeout(idle.current);
    const text = el.value;
    const code = mealCodeIn(text);
    if (code) {
      el.value = '';
      got(code);
      return;
    }
    if (!final) {
      if (text) idle.current = window.setTimeout(() => settle(true), FILL_IDLE_MS);
      return;
    }
    el.value = '';
    if (text.trim().length >= MIN_JUNK) handlers.current.onJunk(text.trim());
  };

  const inputProps = capture
    ? {
        ref: input,
        'aria-label': '扫码窗口',
        'data-testid': 'scan-head',
        inputMode: 'none' as const,
        autoComplete: 'off',
        autoCapitalize: 'off',
        autoCorrect: 'off',
        spellCheck: false,
        tabIndex: -1,
        className: 'pointer-events-none fixed top-0 left-0 size-px opacity-0',
        onInput: () => settle(false),
        onKeyDown: (e: ReactKeyboardEvent<HTMLInputElement>) => {
          if (e.key !== 'Enter' && e.key !== 'Tab') return;
          e.preventDefault();
          settle(true);
        },
        onFocus: () => setReady(true),
        onBlur: () => setReady(false),
      }
    : null;

  return { inputProps, seen, ready, grab };
}

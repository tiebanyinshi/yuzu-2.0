// 悬浮提示（8.2.33 发卡台 / 收银台布局主次，docs/V8233_DESK_LAYOUT.md）：图标按钮、图标导航停上去或键盘 Tab 聚焦时，
// 250 毫秒后在旁边显示功能全名。挂在 body 上（fixed 定位），不被导航、页头的滚动区裁掉。
// 只是视觉提示：按钮自己有 aria-label，读屏照旧读全名，提示层 aria-hidden。
import { cloneElement, useEffect, useRef, useState, type FocusEvent, type MouseEvent, type ReactElement } from 'react';
import { createPortal } from 'react-dom';

type Side = 'right' | 'bottom';
export interface TipChildProps {
  onMouseEnter?: (e: MouseEvent<HTMLElement>) => void;
  onMouseLeave?: (e: MouseEvent<HTMLElement>) => void;
  onFocus?: (e: FocusEvent<HTMLElement>) => void;
  onBlur?: (e: FocusEvent<HTMLElement>) => void;
}

const DELAY = 250;

/** hover=false：只在键盘聚焦时提示（鼠标停上去另有弹出层的，例如导航收起时别的组） */
export function Tip({ label, side = 'bottom', hover = true, children }: { label: string; side?: Side; hover?: boolean; children: ReactElement<TipChildProps> }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // 页面滚动、按 Esc 时收起
  useEffect(() => {
    if (!at) return;
    const hide = () => setAt(null);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && hide();
    window.addEventListener('scroll', hide, true);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('keydown', esc);
    };
  }, [at]);

  const show = (el: HTMLElement, now = false) => {
    window.clearTimeout(timer.current);
    const place = () => {
      const r = el.getBoundingClientRect();
      setAt(side === 'right' ? { x: r.right + 8, y: r.top + r.height / 2 } : { x: r.left + r.width / 2, y: r.bottom + 6 });
    };
    if (now) place();
    else timer.current = window.setTimeout(place, DELAY);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setAt(null);
  };
  const p = children.props;
  const child = cloneElement(children, {
    onMouseEnter: (e: MouseEvent<HTMLElement>) => {
      p.onMouseEnter?.(e);
      if (hover) show(e.currentTarget);
    },
    onMouseLeave: (e: MouseEvent<HTMLElement>) => {
      p.onMouseLeave?.(e);
      hide();
    },
    onFocus: (e: FocusEvent<HTMLElement>) => {
      p.onFocus?.(e);
      // 只有键盘聚焦（Tab）才弹：鼠标点了按钮不再多弹一次
      if (e.currentTarget.matches(':focus-visible')) show(e.currentTarget, true);
    },
    onBlur: (e: FocusEvent<HTMLElement>) => {
      p.onBlur?.(e);
      hide();
    },
  });
  return (
    <>
      {child}
      {at &&
        createPortal(
          <span
            aria-hidden
            role="tooltip"
            data-testid="tip"
            style={{ left: at.x, top: at.y }}
            className={
              'pointer-events-none fixed z-50 animate-fade rounded-md bg-ink px-2 py-1 text-[12.5px] font-semibold whitespace-nowrap text-paper shadow-pop ' +
              (side === 'right' ? '-translate-y-1/2' : '-translate-x-1/2')
            }
          >
            {label}
          </span>,
          document.body,
        )}
    </>
  );
}

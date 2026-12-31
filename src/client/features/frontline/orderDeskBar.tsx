/**
 * 点单页窄屏（商米 V3、竖着的平板）固定在底部的「这一单」（试营业前排查，2026-12-31）：窄屏上菜单和这一单上下排，
 * 菜多的店点完要一路滚过整张菜单才看得到「下单」。排在菜单和底部输入框之间，不盖住最后一道菜；电脑、横着的平板两栏并排，不出这一条。
 */
import { useRef, type RefObject } from 'react';
import { formatYuan } from '@shared/money';
import { Button } from '../../components/ui';

export function OrderBar(p: {
  /** 可滚的那一块、里面「这一单」那一栏 */
  main: RefObject<HTMLElement | null>;
  cart: RefObject<HTMLElement | null>;
  dishes: number;
  total: number;
  /** 点给谁；现在下不了单的写为什么 */
  note: string;
  go: string;
  disabled: boolean;
  onGo: () => void;
}) {
  /** 去看这一单以前菜单滚到哪：再点一下回到那里接着点 */
  const from = useRef(0);
  const toggle = () => {
    const box = p.main.current;
    const cart = p.cart.current;
    if (!box || !cart) return;
    const top = cart.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    const end = Math.min(top, box.scrollHeight - box.clientHeight);
    if (box.scrollTop >= end - 8) return box.scrollTo({ top: from.current, behavior: 'smooth' });
    from.current = box.scrollTop;
    box.scrollTo({ top, behavior: 'smooth' });
  };
  if (!p.dishes) return null;
  return (
    <div className="flex shrink-0 items-stretch gap-2 border-t border-line bg-card px-4 py-2 lg:hidden" data-testid="order-bar-narrow">
      <button
        type="button"
        onClick={toggle}
        title="看这一单；再点一下回到刚才那里接着点"
        className="tap relative min-h-12 min-w-0 flex-1 rounded-[10px] border border-line bg-paper-2 px-3 py-1 text-left"
        data-testid="order-bar-cart"
      >
        <span className="flex flex-wrap justify-between gap-x-1 text-[13px] font-bold">
          <span>这一单 {p.dishes} 道</span>
          <span className="num">{formatYuan(p.total)}</span>
        </span>
        <span className="block truncate text-[12px] text-ink-3">{p.note}</span>
      </button>
      <Button variant="primary" className="h-auto min-h-12 min-w-[88px] shrink-0 text-[16px]" onClick={p.onGo} disabled={p.disabled} data-testid="order-bar-go">
        {p.go}
      </Button>
    </div>
  );
}

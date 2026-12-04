/**
 * 侧栏「新版」一栏放得下几个入口（FrontlineNav 用）：按这一刻侧栏的实际高度量，量出来的是「业务域那一列不用滚动」时最多能列几个。
 *
 * 侧栏（StoreRail）从上往下是：标志、业务域那一列（nav-list，占剩下的高度，放不下才滚）、「新版」一栏、展开 / 收起按钮、环境标识。
 * 「新版」一栏每多一行，业务域那一列就矮一行；业务域那一列的内容（各组、当前组列出来的二级入口）高多少跟「新版」列几个无关。
 * 所以：能给「新版」的高度 = 业务域那一列现在的高度 − 它的内容占掉的 + 「新版」一栏现在占的（连同和上一块之间的间距），
 * 在这个高度里按一行的高度、每行几个（收成图标一个，展开两个）算最多几个。入口数、屏幕高度、哪组打开着都按实际量，不写死。
 *
 * 量不到的时候（「新版」一栏这一刻一个都没列、这种展开 / 收起下又还没量过一行多高）先全列出来量一次，量完马上收回去：
 * 在布局之后、画出来之前做完（useLayoutEffect），屏幕上看不到这一下。
 * 窗口变高变矮、业务域的组打开折起、入口数变了都重算（ResizeObserver 看侧栏、业务域那一列和它里面的每一组）。
 */
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

interface RowMetrics {
  /** 一个入口的高度 */
  item: number;
  /** 行与行之间的间距 */
  gap: number;
  /** 一栏除了入口那几行以外占的高度（上边线、上内边距，展开时还有「新版」两个字） */
  overhead: number;
}

/** 业务域那一列的内容底边（相对这一列内容的顶上）：滑动的底块（绝对定位）不算 */
function contentBottom(list: HTMLElement): number {
  const top = list.getBoundingClientRect().top - list.scrollTop;
  let bottom = 0;
  for (const child of list.children) {
    if (!(child instanceof HTMLElement) || child.classList.contains('mo-indicator')) continue;
    const position = getComputedStyle(child).position;
    if (position === 'absolute' || position === 'fixed') continue;
    bottom = Math.max(bottom, child.getBoundingClientRect().bottom - top);
  }
  return bottom;
}

/**
 * block：「新版」一栏（侧栏的直接子元素，一个都不列时 display: none，但留在页面上）；total：有权限的入口数；columns：每行几个。
 * 返回现在列几个（0 到 total）。
 */
export function useFrontlineFit(block: RefObject<HTMLElement | null>, total: number, columns: number): number {
  const [shown, setShown] = useState(total);
  // 量过的一行多高，按每行几个分开记（展开、收起两种排法不一样）
  const metrics = useRef<Partial<Record<number, RowMetrics>>>({});
  const count = Math.min(shown, total);

  useLayoutEffect(() => {
    const el = block.current;
    const nav = el?.parentElement;
    const list = nav?.querySelector<HTMLElement>('[data-testid="nav-list"]');
    if (!el || !nav || !list || total === 0) return;

    const rows = (n: number) => Math.ceil(n / columns);
    const fit = () => {
      const visible = count > 0 && el.getClientRects().length > 0;
      if (visible) {
        const first = el.querySelector<HTMLElement>('[data-frontline-item]:not(.hidden)');
        const grid = el.querySelector<HTMLElement>('[data-frontline-grid]');
        if (first && grid) {
          const item = first.getBoundingClientRect().height;
          const gap = parseFloat(getComputedStyle(columns > 1 ? grid : el).rowGap) || 0;
          const r = rows(count);
          metrics.current[columns] = { item, gap, overhead: el.getBoundingClientRect().height - (r * item + (r - 1) * gap) };
        }
      }
      const m = metrics.current[columns];
      if (!m) {
        // 这种排法还没量过、这一刻又一个都没列：先全列出来量
        if (count !== total) setShown(total);
        return;
      }
      const navGap = parseFloat(getComputedStyle(nav).rowGap) || 0;
      const used = visible ? el.getBoundingClientRect().height + navGap : 0;
      const room = Math.floor(list.clientHeight - contentBottom(list) + used);
      const need = (n: number) => (n === 0 ? 0 : navGap + m.overhead + rows(n) * m.item + (rows(n) - 1) * m.gap);
      let n = total;
      while (n > 0 && need(n) > room) n--;
      if (n !== count) setShown(n);
    };

    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(fit);
    const watch = () => {
      ro.disconnect();
      ro.observe(nav);
      ro.observe(list);
      for (const child of list.children) ro.observe(child);
    };
    watch();
    // 业务域那一列换了组（权限、功能开关变了）：新的组也要看着
    const mo = new MutationObserver(() => {
      watch();
      fit();
    });
    mo.observe(list, { childList: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [block, total, columns, count]);

  return count;
}

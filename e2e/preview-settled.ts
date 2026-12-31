// 收银台重取应收的那一会儿不认回车（CashierDeskPage 的 ready 要应收预览不在取），也没有字样可等：
// 用例里「页面刚重取应收 → 接着按回车结清」会撞上——只等到请求发出去就按，回车落在应收还没回来的那一会儿，页面不理、用例等到超时
// （2026-12-30：cashier-leave-by-ticks「团员结账刷会员卡」时过时不过，主线的构建上一样）。
// 用法：触发重取之前 const back = watchPreviews(page)，按回车之前 await back()，等这期间发出去的应收预览都回来。
import type { Page, Request } from '@playwright/test';

export function watchPreviews(page: Page): () => Promise<void> {
  const pending: Promise<unknown>[] = [];
  const on = (r: Request) => {
    if (r.url().includes('/api/frontdesk/checkout-preview?')) pending.push(r.response().catch(() => null));
  };
  page.on('request', on);
  return async () => {
    // 等的时候又发出去的（几张手牌各取一次）一起等
    for (let seen = -1; seen !== pending.length; ) {
      seen = pending.length;
      await Promise.all(pending);
    }
    page.off('request', on);
  };
}

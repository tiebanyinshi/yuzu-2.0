import type { Page } from '@playwright/test';

/**
 * 压住一个看板接口的回话：写完以后、看板还没刷新的那一小段，真机上一眨眼就过去，这里停住慢慢按键核对（1 月 1 日内测复盘）。
 * 返回的函数放开（压着的照常取）并拿掉拦截；用例没走到放开就出错的，收尾时调一次也行
 */
export async function holdBoard(page: Page, pathname: string): Promise<() => Promise<void>> {
  let open!: () => void;
  const gate = new Promise<void>((done) => (open = done));
  const on = (u: URL) => u.pathname === pathname;
  await page.route(on, async (route) => {
    await gate;
    await route.continue().catch(() => undefined); // 压着的这会儿页面又重取过一次：前一个已经取消了
  });
  return async () => {
    open();
    await page.unroute(on);
  };
}
